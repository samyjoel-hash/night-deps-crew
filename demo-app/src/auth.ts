import jwt from "jsonwebtoken";

export interface StaffUser {
  name: string;
}

export function issueToken(user: StaffUser, secret: string, ttlSeconds = 3600): string {
  return jwt.sign({ name: user.name }, secret, { algorithm: "HS256", expiresIn: ttlSeconds });
}

/** Returns the staff user a token names, or undefined when the token is expired, forged or malformed. */
export function readToken(token: string, secret: string): StaffUser | undefined {
  try {
    const payload = jwt.verify(token, secret, { algorithms: ["HS256"] });
    if (typeof payload === "string" || typeof payload.name !== "string") return undefined;
    return { name: payload.name };
  } catch (error) {
    if (error instanceof jwt.JsonWebTokenError) return undefined;
    throw error;
  }
}
