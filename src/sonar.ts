import { requestJson } from "./http.ts";
import type { SonarTask } from "./tasks.ts";

export interface Gate {
  /** PENDING: SonarQube has no result for this commit yet. NONE: it has one, but no gate was computed. */
  status: "PENDING" | "OK" | "ERROR" | "NONE";
  failed: string[];
}

interface ProjectStatus {
  projectStatus: { status: string; conditions?: { status: string; metricKey: string; actualValue?: string; errorThreshold?: string }[] };
}

interface IssueAnswer {
  issues: { key: string; rule: string; component: string; line?: number; severity?: string; message: string }[];
}

/** Reads SonarQube Cloud through its Web API. It only ever reads: issues and gates are never changed from here. */
export class Sonar {
  readonly #url: string;
  readonly #token: string;
  readonly #project: string;

  constructor(url: string, token: string, project: string) {
    this.#url = url;
    this.#token = token;
    this.#project = project;
  }

  #get<T>(path: string, query: Record<string, string>): Promise<T> {
    return requestJson<T>(`${this.#url}/api/${path}?${new URLSearchParams(query)}`, { headers: { authorization: `Bearer ${this.#token}` } });
  }

  async openIssues(folder: string): Promise<SonarTask[]> {
    const { issues } = await this.#get<IssueAnswer>("issues/search", {
      componentKeys: this.#project,
      issueStatuses: "OPEN,CONFIRMED",
      ps: "100",
    });
    return issues
      .map((issue) => ({ ...issue, file: issue.component.slice(issue.component.indexOf(":") + 1) }))
      .filter((issue) => issue.file.startsWith(`${folder}/src/`))
      .map(({ key, rule, file, line, severity, message }) => ({
        type: "sonar",
        id: `sonar-${key}`,
        key,
        rule,
        file,
        line: line ?? 1,
        severity: severity ?? "UNKNOWN",
        message,
      }));
  }

  #toGate({ projectStatus }: ProjectStatus): Gate {
    const { status, conditions = [] } = projectStatus;
    const failed = conditions
      .filter((condition) => condition.status === "ERROR")
      .map((condition) => `${condition.metricKey} is ${condition.actualValue ?? "unknown"}, limit ${condition.errorThreshold ?? "unknown"}`);
    return { status: status === "OK" || status === "ERROR" ? status : "NONE", failed };
  }

  /** The gate of a pull request, but only once SonarQube has analysed exactly this commit. */
  async pullGate(pull: number, sha: string): Promise<Gate> {
    const { pullRequests } = await this.#get<{ pullRequests: { key: string; commit?: { sha: string } }[] }>("project_pull_requests/list", {
      project: this.#project,
    });
    if (pullRequests.find((entry) => entry.key === String(pull))?.commit?.sha !== sha) return { status: "PENDING", failed: [] };
    return this.#toGate(await this.#get<ProjectStatus>("qualitygates/project_status", { projectKey: this.#project, pullRequest: String(pull) }));
  }

  async mainGate(): Promise<Gate> {
    return this.#toGate(await this.#get<ProjectStatus>("qualitygates/project_status", { projectKey: this.#project }));
  }
}
