import NextAuth from "next-auth";
import type { Provider } from "next-auth/providers";
import Google from "next-auth/providers/google";
import Facebook from "next-auth/providers/facebook";
import Twitter from "next-auth/providers/twitter";
import Credentials from "next-auth/providers/credentials";
import { DrizzleAdapter } from "@auth/drizzle-adapter";
import bcrypt from "bcrypt";
import { eq } from "drizzle-orm";
import { getDb, users, accounts, sessions, verificationTokens } from "@rentular/db";
import {
  APP_HANDOFF_PROVIDER_ID,
  consumeHandoff,
} from "@rentular/shared/appHandoff";
import { appHandoffStore } from "./appHandoffStore";

const db = getDb();
const providers: Provider[] = [];

/**
 * Which social providers are actually configured in this deployment, as plain
 * data. The app handoff validates the requested provider against this list, so
 * an unconfigured provider is unreachable rather than a button that fails
 * (D-15, D-29, MOB-07). It is kept beside the three pushes below so the two can
 * never drift apart.
 */
export const socialProviderIds: string[] = [];

if (process.env.AUTH_GOOGLE_ID && process.env.AUTH_GOOGLE_SECRET) {
  socialProviderIds.push("google");
  providers.push(
    Google({
      clientId: process.env.AUTH_GOOGLE_ID,
      clientSecret: process.env.AUTH_GOOGLE_SECRET,
      allowDangerousEmailAccountLinking: true,
    })
  );
}

if (process.env.AUTH_FACEBOOK_ID && process.env.AUTH_FACEBOOK_SECRET) {
  socialProviderIds.push("facebook");
  providers.push(
    Facebook({
      clientId: process.env.AUTH_FACEBOOK_ID,
      clientSecret: process.env.AUTH_FACEBOOK_SECRET,
      allowDangerousEmailAccountLinking: true,
    })
  );
}

if (process.env.AUTH_TWITTER_ID && process.env.AUTH_TWITTER_SECRET) {
  socialProviderIds.push("twitter");
  providers.push(
    Twitter({
      clientId: process.env.AUTH_TWITTER_ID,
      clientSecret: process.env.AUTH_TWITTER_SECRET,
      allowDangerousEmailAccountLinking: true,
    })
  );
}

providers.push(
  Credentials({
    name: "Email",
    credentials: {
      email: { label: "Email", type: "email" },
      password: { label: "Password", type: "password" },
    },
    async authorize(credentials) {
      if (!credentials?.email || !credentials?.password) return null;

      const email = String(credentials.email).trim().toLowerCase();
      const password = String(credentials.password);
      if (password.length < 10) return null;

      const result = await db
        .select()
        .from(users)
        .where(eq(users.email, email))
        .limit(1);

      const user = result[0];
      if (!user?.passwordHash) return null;

      const valid = await bcrypt.compare(password, user.passwordHash);
      if (!valid) return null;

      return {
        id: user.id,
        name: user.name,
        email: user.email,
        image: user.image,
      };
    },
  })
);

// The app handoff. A session established in a Chrome Custom Tab lives in
// Chrome's cookie jar, not the Android WebView's (D-03), so the WebView trades
// a single-use code plus the verifier only it holds for a session of its own.
// Letting NextAuth mint that session, rather than hand-forging a JWT or a
// cookie, is what makes the handoff resolve to the very same users row as an
// email and password login: the jwt callback below keys identity on the email
// whichever provider got here (D-06, MOB-03).
//
// It is registered unconditionally and is not a visible way in: pages.signIn
// points at /login, which draws a fixed list of three social buttons, so this
// provider can never be rendered. GET /api/auth/providers does list the id,
// which is a provider id and not a credential.
providers.push(
  Credentials({
    id: APP_HANDOFF_PROVIDER_ID,
    name: "App handoff",
    // Documentation only. next-auth does not validate these, and the real
    // shape gate is isHex64 inside consumeHandoff.
    credentials: {
      code: { label: "Code", type: "text" },
      verifier: { label: "Verifier", type: "text" },
    },
    async authorize(credentials) {
      try {
        const userId = await consumeHandoff(
          appHandoffStore,
          { code: credentials?.code, verifier: credentials?.verifier },
          new Date(),
        );
        if (!userId) return null;

        const result = await db
          .select({
            id: users.id,
            name: users.name,
            email: users.email,
            image: users.image,
          })
          .from(users)
          .where(eq(users.id, userId))
          .limit(1);

        const user = result[0];
        if (!user) return null;

        return {
          id: user.id,
          name: user.name,
          email: user.email,
          image: user.image,
        };
      } catch (err) {
        // The error name and nothing else. @auth/core hands a thrown error to
        // logger.error, so anything interpolated here reaches the log, and on
        // this path the arguments are bearer credentials for a full session
        // (D-11, MOB-04). Refuse rather than rethrow for the same reason.
        const reason = err instanceof Error ? err.name : "UnknownError";
        console.error("[AppHandoff] authorize error:", reason);
        return null;
      }
    },
  })
);

export const { handlers, auth, signIn, signOut } = NextAuth({
  // Map to the app's actual (plural) table names; without this the adapter
  // defaults to singular names (`account`, `session`…) and OAuth sign-in fails
  // with "Table 'rentular.account' doesn't exist". The cast is required because
  // @auth/drizzle-adapter's DefaultMySqlAccountsTable type is stricter than our
  // (runtime-compatible) table definitions; columns match the live DB schema.
  adapter: DrizzleAdapter(db, {
    usersTable: users,
    accountsTable: accounts,
    sessionsTable: sessions,
    verificationTokensTable: verificationTokens,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any),
  providers,
  // trustHost is required for production deployments behind reverse proxies.
  // Without it, NextAuth v5 rejects CSRF tokens in browsers with strict cookie
  // handling (e.g., Chrome) because the host header doesn't match AUTH_URL.
  trustHost: true,
  pages: {
    signIn: "/login",
    error: "/login",
  },
  session: {
    strategy: "jwt",
  },
  callbacks: {
    async jwt({ token, user, account }) {
      if (user) {
        // Use email as the canonical user identifier so that different
        // OAuth providers (Google, Facebook, Twitter) or credentials
        // all map to the same user when they share the same email.
        // The API middleware (authMiddleware.ts) looks up users by email
        // to ensure data consistency across login methods.
        token.id = user.id!;
        token.email = user.email!;
        token.provider = account?.provider;

        // Fetch onboarding status from database to avoid per-request DB queries
        try {
          const db = getDb();
          const dbUser = await db
            .select({ onboardingComplete: users.onboardingComplete })
            .from(users)
            .where(eq(users.email, user.email!))
            .limit(1);
          token.onboardingComplete = dbUser[0]?.onboardingComplete ?? false;
        } catch {
          // Database unavailable at sign-in; default to incomplete
          token.onboardingComplete = false;
        }
      } else if (token.onboardingComplete === false && token.email) {
        // The middleware reads this flag from the token to keep new users on
        // /onboarding. Re-check until it is done, otherwise finishing or
        // skipping onboarding leaves the user bounced back to the wizard
        // until they sign out and in again. Once true it is never queried.
        try {
          const db = getDb();
          const dbUser = await db
            .select({ onboardingComplete: users.onboardingComplete })
            .from(users)
            .where(eq(users.email, token.email as string))
            .limit(1);
          token.onboardingComplete = dbUser[0]?.onboardingComplete ?? false;
        } catch {
          // Keep the current value when the database is unavailable
        }
      }
      return token;
    },
    async session({ session, token }) {
      if (session.user) {
        session.user.id = token.id as string;
        if (token.email) session.user.email = token.email as string;
      }
      session.onboardingComplete = token.onboardingComplete;
      return session;
    },
    async redirect({ url, baseUrl }) {
      if (url.startsWith("/")) return `${baseUrl}${url}`;
      if (new URL(url).origin === baseUrl) return url;
      return baseUrl;
    },
  },
});
