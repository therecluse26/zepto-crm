import { useQuery } from "@tanstack/react-query";
import { createContext, useContext, useMemo, type ReactNode } from "react";
import { PRODUCT_NAME } from "../../shared/config";
import type { Bootstrap, FieldDef, Pipeline, Stage, Tag, UserRef } from "../../shared/types";
import { Button } from "../components/Button";
import { FullPage, Spinner } from "../components/States";
import { ApiError, apiGet } from "../lib/api";

export interface Boot extends Bootstrap {
  isAdmin: boolean;
  /** False for a read-only session. The UI then hides the controls that write. */
  canWrite: boolean;
  userById(id: string | null | undefined): UserRef | undefined;
  stageById(id: string | null | undefined): Stage | undefined;
  pipelineById(id: string | null | undefined): Pipeline | undefined;
  tagById(id: string): Tag | undefined;
  fieldsOf(entity: FieldDef["entity"]): FieldDef[];
  activePipelines: Pipeline[];
  activeUsers: UserRef[];
}

const BootContext = createContext<Boot | null>(null);

/** The signed-in user and the configuration of the workspace: users, pipelines, custom fields, tags. */
export function useBoot(): Boot {
  const boot = useContext(BootContext);
  if (!boot) throw new Error("useBoot must be used inside <SessionGate>");
  return boot;
}

export const BOOT_KEY = ["bootstrap"] as const;

/**
 * Loads the signed-in user before the app renders. The three blocking states have their own screen:
 * Access is not configured, the visitor is not signed in, or the account is disabled.
 */
export function SessionGate({ children }: { children: ReactNode }) {
  const query = useQuery({
    queryKey: BOOT_KEY,
    queryFn: ({ signal }) => apiGet<Bootstrap>("/bootstrap", undefined, signal),
    retry: (count, error) => error instanceof ApiError && error.status === 0 && count < 2,
    staleTime: 5 * 60_000,
  });
  const data = query.data;
  const boot = useMemo<Boot | null>(() => {
    if (!data) return null;
    const users = new Map(data.users.map((u) => [u.id, u]));
    const stages = new Map(data.pipelines.flatMap((p) => p.stages).map((s) => [s.id, s]));
    const pipelines = new Map(data.pipelines.map((p) => [p.id, p]));
    const tags = new Map(data.tags.map((t) => [t.id, t]));
    return {
      ...data,
      isAdmin: data.user.role === "admin",
      canWrite: data.scope === "full",
      userById: (id) => (id ? users.get(id) : undefined),
      stageById: (id) => (id ? stages.get(id) : undefined),
      pipelineById: (id) => (id ? pipelines.get(id) : undefined),
      tagById: (id) => tags.get(id),
      fieldsOf: (entity) => data.fields.filter((f) => f.entity === entity),
      activePipelines: data.pipelines.filter((p) => p.archivedAt === null),
      activeUsers: data.users.filter((u) => u.status === "active"),
    };
  }, [data]);

  if (boot) return <BootContext.Provider value={boot}>{children}</BootContext.Provider>;
  if (query.isPending) {
    return (
      <div className="flex min-h-dvh items-center justify-center">
        <Spinner />
      </div>
    );
  }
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
      <p>{query.error?.message ?? "Unknown error"}</p>
      <Button variant="primary" onClick={() => void query.refetch()}>
        Try again
      </Button>
    </FullPage>
  );
}

function SetupScreen() {
  const code = "rounded-sm border border-line bg-fill px-1 py-0.5 font-mono text-xs text-fg break-words";
  return (
    <FullPage title={`${PRODUCT_NAME} is installed. Sign-in is not set up.`}>
      <p>The app serves no data until Cloudflare Access protects it. Do these steps once:</p>
      <ol className="list-decimal space-y-2 pl-5">
        <li>
          In the Cloudflare dashboard, open{" "}
          <strong className="text-fg">Zero Trust → Access controls → Applications</strong> and add a
          self-hosted application for this address.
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
