import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { UserRef } from "../../../shared/types";
import { BOOT_KEY, useBoot } from "../../app/session";
import { Avatar, Badge } from "../../components/Bits";
import { Button } from "../../components/Button";
import { NativeSelect } from "../../components/Form";
import { errorText, toast } from "../../components/Toast";
import { apiPatch } from "../../lib/api";
import { SettingsIntro } from "./SettingsLayout";

export function MembersSettings() {
  const boot = useBoot();
  const client = useQueryClient();
  const update = useMutation({
    mutationFn: ({ id, ...patch }: { id: string; role?: UserRef["role"]; status?: UserRef["status"] }) =>
      apiPatch<UserRef>(`/users/${id}`, patch),
    onSuccess: () => client.invalidateQueries({ queryKey: BOOT_KEY }),
    onError: (error) => toast.error(errorText(error)),
  });
  return (
    <>
      <SettingsIntro title="Members">
        Cloudflare Access decides who can sign in. A person shows here after the first sign-in.
        {boot.isAdmin
          ? " An admin can change pipelines, fields, members and integrations."
          : " Only an admin can change roles."}
      </SettingsIntro>
      <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
        {boot.users.map((user) => {
          const self = user.id === boot.user.id;
          return (
            <li key={user.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
              <Avatar name={user.name} size="md" />
              <div className="min-w-0 flex-1 basis-32">
                <div className="flex items-center gap-2 truncate text-sm font-medium">
                  <span className="truncate">{user.name}</span>
                  {self && <span className="text-xs font-normal text-subtle">you</span>}
                  {user.status === "disabled" && <Badge tone="danger">Disabled</Badge>}
                </div>
                <div className="truncate text-sm text-muted">{user.email}</div>
              </div>
              {boot.isAdmin ? (
                <>
                  <NativeSelect
                    aria-label={`Role of ${user.name}`}
                    value={user.role}
                    disabled={update.isPending}
                    onChange={(event) =>
                      update.mutate({ id: user.id, role: event.target.value as UserRef["role"] })
                    }
                    className="w-auto"
                  >
                    <option value="admin">Admin</option>
                    <option value="member">Member</option>
                  </NativeSelect>
                  <Button
                    disabled={update.isPending || self}
                    title={self ? "You cannot disable your own account" : undefined}
                    onClick={() =>
                      update.mutate({ id: user.id, status: user.status === "active" ? "disabled" : "active" })
                    }
                    className="w-20"
                  >
                    {user.status === "active" ? "Disable" : "Enable"}
                  </Button>
                </>
              ) : (
                <span className="text-sm text-muted">{user.role === "admin" ? "Admin" : "Member"}</span>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}
