import { getRouteApi } from "@tanstack/react-router";
import { Users } from "lucide-react";
import type { AnyRecord, Deal, Person } from "../../../shared/types";
import { useBoot } from "../../app/session";
import { openCreate } from "../../app/ui-store";
import { formatMoney } from "../../lib/format";
import { RecordListPage } from "../records/RecordListPage";
import { RecordPage, RelatedList } from "../records/RecordPage";

const listRoute = getRouteApi("/people");
const recordRoute = getRouteApi("/people/$id");

export function personLine(record: AnyRecord): string {
  const person = record as Person;
  return [person.title, person.companyName].filter(Boolean).join(" · ") || (person.email ?? "");
}

export function PeoplePage() {
  const search = listRoute.useSearch();
  const navigate = listRoute.useNavigate();
  return (
    <RecordListPage
      entity="person"
      search={search}
      onSearch={(next) => void navigate({ search: next, replace: true })}
      icon={<Users className="size-5" />}
      emptyText="Add the people you sell to. Each person gets a timeline, tasks and links to a company and to deals."
      phoneLine={personLine}
    />
  );
}

export function DealLine({ deal }: { deal: Deal }) {
  const boot = useBoot();
  return (
    <>
      {deal.status === "open"
        ? (boot.stageById(deal.stageId)?.name ?? "")
        : deal.status === "won"
          ? "Won"
          : "Lost"}
      {deal.value > 0 && (
        <span className="tabular">· {formatMoney(deal.value, boot.workspace.currency)}</span>
      )}
    </>
  );
}

export function PersonPage() {
  const { id } = recordRoute.useParams();
  return (
    <RecordPage
      key={id}
      entity="person"
      id={id}
      subtitle={(person) => personLine(person)}
      related={(person) => (
        <RelatedList
          entity="deal"
          title="Deals"
          filter={{ field: "personId", op: "eq", value: person.id }}
          line={(deal) => <DealLine deal={deal} />}
          onAdd={() =>
            openCreate("deal", {
              people: [{ id: person.id, name: person.name }],
              company: person.companyId ? { id: person.companyId, name: person.companyName ?? "" } : null,
            })
          }
        />
      )}
    />
  );
}
