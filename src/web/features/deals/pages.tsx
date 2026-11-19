import { getRouteApi, Link } from "@tanstack/react-router";
import { CircleDollarSign, Columns3, Plus, Rows3 } from "lucide-react";
import type { ReactNode } from "react";
import type { AnyRecord, Deal } from "../../../shared/types";
import { useBoot } from "../../app/session";
import { openCreate } from "../../app/ui-store";
import { PageHeader } from "../../components/Bits";
import { Button, Kbd } from "../../components/Button";
import { NativeSelect } from "../../components/Form";
import { EmptyState } from "../../components/States";
import { cn } from "../../lib/cn";
import { formatMoney } from "../../lib/format";
import { RecordListPage } from "../records/RecordListPage";
import { RecordPage } from "../records/RecordPage";
import { Board } from "./Board";
import { DealBanner, DealPeople } from "./DealParts";

const listRoute = getRouteApi("/deals");
const recordRoute = getRouteApi("/deals/$id");

function ViewSwitch({
  view,
  onView,
}: {
  view: "board" | "table";
  onView: (view: "board" | "table") => void;
}) {
  const options = [
    { key: "board" as const, label: "Board", icon: Columns3 },
    { key: "table" as const, label: "Table", icon: Rows3 },
  ];
  return (
    <div role="group" aria-label="View" className="flex rounded-md border border-line-strong p-px">
      {options.map((option) => (
        <button
          key={option.key}
          type="button"
          aria-pressed={view === option.key}
          onClick={() => onView(option.key)}
          className={cn(
            "flex h-[26px] items-center gap-1.5 rounded-[5px] px-2 text-sm font-medium max-md:h-[38px] max-md:px-2.5",
            view === option.key ? "bg-fill-strong text-fg" : "text-muted hover:text-fg",
          )}
        >
          <option.icon aria-hidden className="size-3.5" />
          <span className="max-md:sr-only">{option.label}</span>
        </button>
      ))}
    </div>
  );
}

export function DealsPage() {
  const boot = useBoot();
  const search = listRoute.useSearch();
  const navigate = listRoute.useNavigate();
  const pipelines = boot.activePipelines;
  const pipeline = pipelines.find((p) => p.id === search.pipeline) ?? pipelines[0];
  const view = search.view === "table" ? "table" : "board";

  if (!pipeline) {
    return (
      <div className="flex h-full flex-col">
        <PageHeader title="Deals" />
        <EmptyState
          icon={<CircleDollarSign className="size-5" />}
          title="No pipeline yet"
          action={
            boot.isAdmin && (
              <Link to="/settings/pipelines" className="font-medium text-accent-text hover:underline">
                Open the pipeline settings
              </Link>
            )
          }
        >
          {boot.isAdmin
            ? "A deal moves through the stages of a pipeline. Add a pipeline first."
            : "A deal moves through the stages of a pipeline. Ask an admin to add a pipeline."}
        </EmptyState>
      </div>
    );
  }

  const toolbar: ReactNode = (
    <>
      {pipelines.length > 1 && (
        <NativeSelect
          aria-label="Pipeline"
          value={pipeline.id}
          onChange={(event) =>
            void navigate({ search: (prev) => ({ ...prev, pipeline: event.target.value }), replace: true })
          }
          className="w-auto max-w-40"
        >
          {pipelines.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </NativeSelect>
      )}
      <ViewSwitch
        view={view}
        onView={(next) =>
          void navigate({
            search: (prev) => ({ pipeline: prev.pipeline, view: next === "table" ? "table" : undefined }),
            replace: true,
          })
        }
      />
    </>
  );

  if (view === "table") {
    return (
      <RecordListPage
        entity="deal"
        search={search}
        onSearch={(next) =>
          void navigate({
            search: (prev) => ({ pipeline: prev.pipeline, view: prev.view, ...next }),
            replace: true,
          })
        }
        filter={{ field: "pipelineId", op: "eq", value: pipeline.id }}
        pipelineId={pipeline.id}
        icon={<CircleDollarSign className="size-5" />}
        emptyText="This pipeline has no deals. A deal has a value, a stage and an outcome: won or lost."
        phoneLine={(record: AnyRecord) => {
          const deal = record as Deal;
          const stage =
            deal.status === "open"
              ? boot.stageById(deal.stageId)?.name
              : deal.status === "won"
                ? "Won"
                : "Lost";
          return [
            deal.value > 0 ? formatMoney(deal.value, boot.workspace.currency) : null,
            stage,
            deal.companyName,
          ]
            .filter(Boolean)
            .join(" · ");
        }}
        toolbar={toolbar}
      />
    );
  }

  return (
    <div className="flex h-full flex-col">
      <PageHeader title="Deals">
        {toolbar}
        {boot.canWrite && (
          <Button
            variant="primary"
            icon={<Plus className="size-4" />}
            onClick={() => openCreate("deal", { pipelineId: pipeline.id })}
          >
            <span className="max-md:sr-only">New deal</span>
            <span className="max-md:hidden">
              <Kbd>C</Kbd>
            </span>
          </Button>
        )}
      </PageHeader>
      <div className="min-h-0 flex-1">
        <Board key={pipeline.id} pipeline={pipeline} />
      </div>
    </div>
  );
}

export function DealPage() {
  const { id } = recordRoute.useParams();
  const boot = useBoot();
  return (
    <RecordPage
      key={id}
      entity="deal"
      id={id}
      subtitle={(deal) =>
        [deal.value > 0 ? formatMoney(deal.value, boot.workspace.currency) : null, deal.companyName]
          .filter(Boolean)
          .join(" · ")
      }
      banner={(deal) => <DealBanner deal={deal} />}
      related={(deal) => <DealPeople deal={deal} />}
    />
  );
}
