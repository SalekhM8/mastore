import { z } from "zod";

/** Shared validation for the auth forms. Password floor matches the hosted Supabase policy. */
export const PASSWORD_MIN = 10;

export const Email = z.string().trim().toLowerCase().email();
export const Password = z.string().min(PASSWORD_MIN).max(128);
export const Next = z.string().startsWith("/").default("/app");

export function appUrl(): string {
  return process.env.APP_URL ?? "http://localhost:3000";
}
