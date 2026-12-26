import {
  createHash,
  createHmac,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import {
  CITY_DEFAULT_LOCATIONS,
  type Allergen,
  type City,
  type Diet,
  type EvalTokenInput,
  type LoginInput,
  type SignupInput,
  type UpdateProfileInput,
  type UserProfile,
  resolveCity,
} from '@twiggy/shared';
import { config } from '../config.js';
import { db } from '../db/index.js';
import { apiTokens, users } from '../db/schema.js';
import { AppError } from '../errors.js';

export interface AuthenticatedUser {
  id: string;
  email: string | null;
  name: string;
  is_eval_user: boolean;
  city: City;
  address: string;
  lat: number;
  lng: number;
  diet: Diet;
  allergens: Allergen[];
  budget: number;
  created_at: Date;
}

function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split(':');
  const salt = parts[0];
  const hashHex = parts[1];
  if (!salt || !hashHex) return false;
  const derived = scryptSync(password, salt, 64);
  const expected = Buffer.from(hashHex, 'hex');
  if (derived.length !== expected.length) return false;
  return timingSafeEqual(derived, expected);
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function base64UrlEncode(input: string): string {
  return Buffer.from(input, 'utf8').toString('base64url');
}

function signJwt(payload: Record<string, unknown>): string {
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = base64UrlEncode(JSON.stringify(payload));
  const sig = createHmac('sha256', config.jwtSecret)
    .update(`${header}.${body}`)
    .digest('base64url');
  return `${header}.${body}.${sig}`;
}

function verifyJwtSignature(token: string): boolean {
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const [header, body, sig] = parts;
  if (!header || !body || !sig) return false;
  const expected = createHmac('sha256', config.jwtSecret)
    .update(`${header}.${body}`)
    .digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length) return false;
  return timingSafeEqual(sigBuf, expBuf);
}

function toUserProfile(u: typeof users.$inferSelect): UserProfile {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    is_eval_user: u.is_eval_user,
    city: resolveCity(u.city),
    address: u.address,
    lat: u.lat,
    lng: u.lng,
    diet: u.diet,
    allergens: u.allergens,
    budget: u.budget,
    created_at: u.created_at.toISOString(),
  };
}

function toAuthUser(u: typeof users.$inferSelect): AuthenticatedUser {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    is_eval_user: u.is_eval_user,
    city: resolveCity(u.city),
    address: u.address,
    lat: u.lat,
    lng: u.lng,
    diet: u.diet,
    allergens: u.allergens,
    budget: u.budget,
    created_at: u.created_at,
  };
}

async function issueBearerToken(userId: string, label: string, ttlDays = 7): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000);
  const expSec = nowSec + ttlDays * 24 * 60 * 60;
  const jti = randomBytes(16).toString('hex');
  const token = signJwt({ sub: userId, jti, iat: nowSec, exp: expSec, label });

  await db.insert(apiTokens).values({
    user_id: userId,
    token_hash: hashToken(token),
    label,
    expires_at: new Date(expSec * 1000),
  });

  return token;
}

export async function signup(
  input: SignupInput,
): Promise<{ token: string; user: UserProfile }> {
  const existing = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, input.email.toLowerCase()))
    .limit(1);
  if (existing.length > 0) {
    throw new AppError('CONFLICT', 'An account with this email already exists.', 409);
  }

  const loc = CITY_DEFAULT_LOCATIONS[input.city];
  const [created] = await db
    .insert(users)
    .values({
      email: input.email.toLowerCase(),
      password_hash: hashPassword(input.password),
      name: input.name,
      is_eval_user: false,
      city: input.city,
      address: input.address ?? loc.address,
      lat: loc.lat,
      lng: loc.lng,
      diet: input.diet,
      allergens: input.allergens,
      budget: input.budget,
    })
    .returning();

  if (!created) {
    throw new AppError('INTERNAL_ERROR', 'Failed to create user account.', 500);
  }

  const token = await issueBearerToken(created.id, 'session');
  return { token, user: toUserProfile(created) };
}

export async function login(
  input: LoginInput,
): Promise<{ token: string; user: UserProfile }> {
  const [user] = await db
    .select()
    .from(users)
    .where(eq(users.email, input.email.toLowerCase()))
    .limit(1);

  if (!user || !user.password_hash || !verifyPassword(input.password, user.password_hash)) {
    throw new AppError('UNAUTHORIZED', 'Invalid email or password.', 401);
  }

  const token = await issueBearerToken(user.id, 'session');
  return { token, user: toUserProfile(user) };
}

export async function createEvalUserAndToken(
  input: EvalTokenInput,
): Promise<{ token: string; user: UserProfile }> {
  const loc = CITY_DEFAULT_LOCATIONS[input.city];
  const shortId = randomBytes(4).toString('hex');

  const [created] = await db
    .insert(users)
    .values({
      email: null,
      password_hash: null,
      name: input.name ?? `Eval User ${shortId}`,
      is_eval_user: true,
      city: input.city,
      address: input.address ?? loc.address,
      lat: loc.lat,
      lng: loc.lng,
      diet: input.diet,
      allergens: input.allergens,
      budget: input.budget,
    })
    .returning();

  if (!created) {
    throw new AppError('INTERNAL_ERROR', 'Failed to create eval user.', 500);
  }

  const token = await issueBearerToken(created.id, 'eval', 1);
  return { token, user: toUserProfile(created) };
}

export async function authenticateBearerToken(rawToken: string): Promise<AuthenticatedUser> {
  const token = rawToken.trim();
  if (!token || !verifyJwtSignature(token)) {
    throw new AppError('UNAUTHORIZED', 'Invalid or malformed bearer token.', 401);
  }

  const tokenHash = hashToken(token);
  const rows = await db
    .select({
      token: apiTokens,
      user: users,
    })
    .from(apiTokens)
    .innerJoin(users, eq(apiTokens.user_id, users.id))
    .where(and(eq(apiTokens.token_hash, tokenHash), isNull(apiTokens.revoked_at)))
    .limit(1);

  const row = rows[0];
  if (!row) {
    throw new AppError('UNAUTHORIZED', 'Token not recognized or has been revoked.', 401);
  }

  if (row.token.expires_at && row.token.expires_at.getTime() <= Date.now()) {
    throw new AppError('UNAUTHORIZED', 'Bearer token has expired.', 401);
  }

  return toAuthUser(row.user);
}

export async function updateUserProfile(
  userId: string,
  input: UpdateProfileInput,
): Promise<UserProfile> {
  const [current] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!current) {
    throw new AppError('NOT_FOUND', 'User not found.', 404);
  }

  const nextCity = input.city ?? resolveCity(current.city);
  const cityChanged = nextCity !== current.city;
  const cityLoc = CITY_DEFAULT_LOCATIONS[nextCity];

  const [updated] = await db
    .update(users)
    .set({
      name: input.name ?? current.name,
      city: nextCity,
      address: input.address ?? (cityChanged ? cityLoc.address : current.address),
      lat: input.lat ?? (cityChanged ? cityLoc.lat : current.lat),
      lng: input.lng ?? (cityChanged ? cityLoc.lng : current.lng),
      diet: input.diet ?? current.diet,
      allergens: input.allergens ?? current.allergens,
      budget: input.budget ?? current.budget,
      updated_at: new Date(),
    })
    .where(eq(users.id, userId))
    .returning();

  if (!updated) {
    throw new AppError('INTERNAL_ERROR', 'Failed to update profile.', 500);
  }

  return toUserProfile(updated);
}

export async function revokeToken(rawToken: string): Promise<void> {
  const tokenHash = hashToken(rawToken.trim());
  await db
    .update(apiTokens)
    .set({ revoked_at: new Date() })
    .where(eq(apiTokens.token_hash, tokenHash));
}

export async function getUserProfile(userId: string): Promise<UserProfile> {
  const [u] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!u) throw new AppError('NOT_FOUND', 'User not found.', 404);
  return toUserProfile(u);
}
