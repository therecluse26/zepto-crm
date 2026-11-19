import { getRouteApi } from "@tanstack/react-router";
import { Building2 } from "lucide-react";
import type { Company } from "../../../shared/types";
import { openCreate } from "../../app/ui-store";
import { DealLine } from "../people/pages";
import { RecordListPage } from "../records/RecordListPage";
import { RecordPage, RelatedList } from "../records/RecordPage";

const listRoute = getRouteApi("/companies");
const recordRoute = getRouteApi("/companies/$id");

export function CompaniesPage() {
  const search = listRoute.useSearch();
  const navigate = listRoute.useNavigate();
  return (
    <RecordListPage
      entity="company"
      search={search}
      onSearch={(next) => void navigate({ search: next, replace: true })}
      icon={<Building2 className="size-5" />}
      emptyText="A company groups its people and its deals. The timeline of a company shows the work on all of them."
      phoneLine={(record) => (record as Company).domain ?? ""}
    />
  );
}

export function CompanyPage() {
  const { id } = recordRoute.useParams();
  return (
    <RecordPage
      key={id}
      entity="company"
      id={id}
      subtitle={(company) => company.domain}
      related={(company) => {
        const link = { id: company.id, name: company.name };
        return (
          <>
            <RelatedList
              entity="person"
              title="People"
              filter={{ field: "companyId", op: "eq", value: company.id }}
              line={(person) => person.title}
              onAdd={() => openCreate("person", { company: link })}
            />
            <RelatedList
              entity="deal"
              title="Deals"
              filter={{ field: "companyId", op: "eq", value: company.id }}
              line={(deal) => <DealLine deal={deal} />}
              onAdd={() => openCreate("deal", { company: link })}
            />
          </>
        );
      }}
    />
  );
}
