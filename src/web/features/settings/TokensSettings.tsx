import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound, Plus } from "lucide-react";
import { useState } from "react";
import { MAX_TOKENS_PER_USER, PRODUCT_NAME } from "../../../shared/config";
import type { ApiToken } from "../../../shared/types";
import { useBoot } from "../../app/session";
import { Badge } from "../../components/Bits";
import { Button } from "../../components/Button";
import { Field, Input } from "../../components/Form";
import { Confirm, Dialog, DialogActions } from "../../components/Overlay";
import { EmptyState } from "../../components/States";
import { errorText, toast } from "../../components/Toast";
import { apiDelete, apiGet, apiPost } from "../../lib/api";
import { formatDate, formatDay } from "../../lib/format";
import { CopyField, FormError, ListState, listClass, rowClass, SecretDialog } from "./IntegrationParts";
import { SettingsIntro } from "./SettingsLayout";

type Created = ApiToken & { token: string };
type Scope = ApiToken["scope"];

const SCOPES: { value: Scope; label: string; hint: string }[] = [
  { value: "full", label: "Full access", hint: "The token can do what you can do." },
  { value: "read", label: "Read only", hint: "The token can read and export. It cannot change data." },
];

const restUrl = () => `${window.location.origin}/ext/api/v1`;
const mcpUrl = () => `${window.location.origin}/ext/mcp`;
const curlExample = (token: string) =>
  `curl -H "Authorization: Bearer ${token}" \\\n  "${restUrl()}/people?limit=10"`;
const mcpExample = (token: string) =>
  `claude mcp add --transport http ${PRODUCT_NAME} ${mcpUrl()} \\\n  --header "Authorization: Bearer ${token}"`;

function TokenDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (token: Created) => void }) {
  const [name, setName] = useState("");
  const [scope, setScope] = useState<Scope>("full");
  const create = useMutation({
    mutationFn: () => apiPost<Created>("/tokens", { name: name.trim(), scope }),
    onSuccess: onCreated,
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()} title="New API token">
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          create.mutate();
        }}
      >
        <Field label="Name" hint="Where you use the token, for example: Claude on my laptop.">
          {(props) => (
            <Input
              {...props}
              required
              autoFocus
              maxLength={80}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          )}
        </Field>
        <fieldset>
          <legend className="mb-1.5 text-xs font-medium text-muted">Access</legend>
          <div className="space-y-2 text-sm">
            {SCOPES.map((option) => (
              <label key={option.value} className="flex items-start gap-2">
                <input
                  type="radio"
                  name="scope"
                  className="mt-1 accent-[var(--accent)]"
                  checked={scope === option.value}
                  onChange={() => setScope(option.value)}
                />
                <span>
                  {option.label}
                  <span className="block text-xs text-muted">{option.hint}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <FormError error={create.error} />
        <DialogActions>
          <Button type="submit" variant="primary" disabled={create.isPending || name.trim() === ""}>
            Create token
          </Button>
          <Button onClick={onClose}>Cancel</Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

/** API tokens of the user, for the REST API and the MCP server. An admin can see and revoke all tokens. */
export function TokensSettings() {
  const boot = useBoot();
  const client = useQueryClient();
  const [everyone, setEveryone] = useState(false);
  const [dialog, setDialog] = useState(false);
  const [created, setCreated] = useState<Created | null>(null);
  const [revoking, setRevoking] = useState<ApiToken | null>(null);
  const all = boot.isAdmin && everyone;
  const list = useQuery({
    queryKey: ["tokens", all],
    queryFn: async ({ signal }) =>
      (await apiGet<{ items: ApiToken[] }>("/tokens", all ? { all: "true" } : undefined, signal)).items,
  });
  const refresh = () => client.invalidateQueries({ queryKey: ["tokens"] });
  const revoke = useMutation({
    mutationFn: (id: string) => apiDelete<unknown>(`/tokens/${id}`),
    onSuccess: () => {
      toast.info("The token is revoked");
      return refresh();
    },
    onError: (error) => toast.error(errorText(error)),
  });
  const items = list.data ?? [];
  const mine = items.filter((token) => token.userId === boot.user.id).length;
  const full = !all && mine >= MAX_TOKENS_PER_USER;

  return (
    <>
      <SettingsIntro
        title="API tokens"
        action={
          <Button
            variant="primary"
            icon={<Plus className="size-4" />}
            disabled={full}
            title={full ? `The limit is ${MAX_TOKENS_PER_USER} tokens. Revoke one first.` : undefined}
            onClick={() => setDialog(true)}
          >
            New API token
          </Button>
        }
      >
        A token lets a script or an AI assistant work in the CRM as you. The token has your role. Revoke a
        token when you do not use it.
      </SettingsIntro>

      {boot.isAdmin && (
        <label className="mb-3 flex min-h-6 w-fit items-center gap-2 text-sm max-md:min-h-9">
          <input
            type="checkbox"
            className="size-3.5 accent-[var(--accent)]"
            checked={everyone}
            onChange={(e) => setEveryone(e.target.checked)}
          />
          Show the tokens of all members
        </label>
      )}

      <ListState pending={list.isPending} error={list.error}>
        {items.length === 0 ? (
          <EmptyState
            className="rounded-lg border border-dashed border-line py-8"
            icon={<KeyRound className="size-5" />}
            title="No API tokens"
          >
            Create a token to connect a script or an MCP client.
          </EmptyState>
        ) : (
          <ul aria-label="API tokens" className={listClass}>
            {items.map((token) => (
              <li key={token.id} className={rowClass}>
                <div className="min-w-0 flex-1 basis-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-sm font-medium">{token.name}</span>
                    <Badge tone={token.scope === "read" ? "neutral" : "accent"}>
                      {token.scope === "read" ? "Read only" : "Full access"}
                    </Badge>
                  </div>
                  <div className="mt-0.5 text-xs text-muted">
                    {all && <>{boot.userById(token.userId)?.name ?? "A removed user"} · </>}
                    Created {formatDay(token.createdAt)} ·{" "}
                    {token.lastUsedDay ? `Last used ${formatDate(token.lastUsedDay)}` : "Never used"}
                  </div>
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Revoke: ${token.name}`}
                  onClick={() => setRevoking(token)}
                >
                  Revoke
                </Button>
              </li>
            ))}
          </ul>
        )}
      </ListState>

      <h3 className="mt-8 mb-2 text-sm font-semibold">How to connect</h3>
      <div className="space-y-4 rounded-lg border border-line bg-surface p-3">
        <p className="text-sm text-muted">
          Send the token in the header <code className="font-mono text-xs text-fg">Authorization</code> of
          each request. The file <code className="font-mono text-xs text-fg">docs/api-reference.md</code> in
          the repository lists every route and every tool.
        </p>
        <CopyField label="REST API" value={curlExample("YOUR_TOKEN")} block />
        <CopyField label="MCP server, for example with Claude Code" value={mcpExample("YOUR_TOKEN")} block />
      </div>

      {dialog && (
        <TokenDialog
          onClose={() => setDialog(false)}
          onCreated={(token) => {
            setDialog(false);
            setCreated(token);
            void refresh();
          }}
        />
      )}
      {created && (
        <SecretDialog title="The API token is ready" onClose={() => setCreated(null)}>
          <CopyField label="API token" value={created.token} />
          <CopyField label="REST API" value={curlExample(created.token)} block />
          <CopyField
            label="MCP server, for example with Claude Code"
            value={mcpExample(created.token)}
            block
          />
        </SecretDialog>
      )}
      <Confirm
        open={revoking !== null}
        onOpenChange={(open) => !open && setRevoking(null)}
        title={`Revoke the token ${revoking?.name ?? ""}?`}
        confirmLabel="Revoke token"
        onConfirm={() => {
          if (revoking) revoke.mutate(revoking.id);
          setRevoking(null);
        }}
      >
        Each script and each client that uses this token stops at once. You cannot undo this.
      </Confirm>
    </>
  );
}
