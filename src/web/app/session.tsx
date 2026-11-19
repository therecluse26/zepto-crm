import { useQuery } from "@tanstack/react-query";
import { createContext, useContext, type ReactNode } from "react";
import { PRODUCT_NAME } from "../../shared/config";
import { Button } from "../components/Button";
import { FullPage, Spinner } from "../components/States";
import { ApiError, apiGet } from "../lib/api";

export interface Me {
  user: { id: string; email: string; name: string; role: "admin" | "member" };
  via: "access" | "dev" | "token";
  environment: "production" | "development";
}

const SessionContext = createContext<Me | null>(null);

export function useMe(): Me {
  const me = useContext(SessionContext);
  if (!me) throw new Error("useMe must be used inside <SessionGate>");
  return me;
}

/**
 * Loads the signed-in user before the app renders. The three blocking states have their own screen:
 * Access is not configured, the visitor is not signed in, or the account is disabled.
 */
export function SessionGate({ children }: { children: ReactNode }) {
  const query = useQuery({
    queryKey: ["me"],
    queryFn: ({ signal }) => apiGet<Me>("/me", undefined, signal),
    retry: (count, error) => error instanceof ApiError && error.status === 0 && count < 2,
    staleTime: 5 * 60_000,
  });

  if (query.isPending) {
    return (
      <div className="flex min-h-dvh items-center justify-center">
        <Spinner />
      </div>
    );
  }
  if (query.isError) {
    const error = query.error instanceof ApiError ? query.error : null;
    if (error?.code === "access_not_configured") return <SetupScreen />;
    if (error?.status === 401) {
      return (
        <FullPage title="Sign-in is required">
          <p>
            This address is not behind Cloudflare Access, or your session ended. {PRODUCT_NAME} accepts only
            visitors that Cloudflare Access has signed in.
          </p>
          <Button variant="primary" onClick={() => window.location.reload()}>
            Reload
          </Button>
        </FullPage>
      );
    }
    if (error?.status === 403) {
      return (
        <FullPage title="Your account is disabled">
          <p>An admin of this workspace disabled your account. Ask an admin to enable it again.</p>
        </FullPage>
      );
    }
    return (
      <FullPage title="The app did not load">
        <p>{query.error.message}</p>
        <Button variant="primary" onClick={() => void query.refetch()}>
          Try again
        </Button>
      </FullPage>
    );
  }
  return <SessionContext.Provider value={query.data}>{children}</SessionContext.Provider>;
}

function SetupScreen() {
  const code = "rounded-sm border border-line bg-fill px-1 py-0.5 font-mono text-xs text-fg";
  return (
    <FullPage title={`${PRODUCT_NAME} is installed. Sign-in is not set up.`}>
      <p>The app serves no data until Cloudflare Access protects it. Do these steps once:</p>
      <ol className="list-decimal space-y-2 pl-5">
        <li>
          In the Cloudflare dashboard, open{" "}
          <strong className="text-fg">Zero Trust → Access → Applications</strong> and add a self-hosted
          application for this address.
        </li>
        <li>Add a policy that allows the people of your team.</li>
        <li>
          Copy the <strong className="text-fg">Application Audience (AUD) Tag</strong> and your team domain,
          for example <span className={code}>https://your-team.cloudflareaccess.com</span>.
        </li>
        <li>
          In the settings of this Worker, add the secrets <span className={code}>ACCESS_TEAM_DOMAIN</span> and{" "}
          <span className={code}>ACCESS_AUD</span>.
        </li>
        <li>Reload this page.</li>
      </ol>
      <p>The README of the project explains each step.</p>
    </FullPage>
  );
}
