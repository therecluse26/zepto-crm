import {
  closestCorners,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
  type UniqueIdentifier,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Board as BoardData, Deal, Pipeline, Stage } from "../../../shared/types";
import { useBoot } from "../../app/session";
import { openCreate } from "../../app/ui-store";
import { Avatar } from "../../components/Bits";
import { Button, IconButton } from "../../components/Button";
import { EmptyState, Spinner } from "../../components/States";
import { apiGet } from "../../lib/api";
import { cn } from "../../lib/cn";
import { dueState, formatDue, formatMoney } from "../../lib/format";
import { keys, recordPath, useUpdateRecord } from "../../lib/records";

type Columns = Record<string, string[]>;

function toColumns(pipeline: Pipeline, deals: Deal[]): Columns {
  const columns: Columns = Object.fromEntries(pipeline.stages.map((stage) => [stage.id, [] as string[]]));
  for (const deal of [...deals].sort((a, b) => a.position - b.position)) columns[deal.stageId]?.push(deal.id);
  return columns;
}

function CardBody({ deal }: { deal: Deal }) {
  const boot = useBoot();
  const owner = boot.userById(deal.ownerId);
  const due = dueState(deal.expectedCloseDate);
  return (
    <>
      <div className="text-sm leading-5 font-medium">{deal.name}</div>
      {deal.companyName && <div className="mt-0.5 truncate text-xs text-muted">{deal.companyName}</div>}
      <div className="mt-2 flex items-center gap-2 text-xs">
        <span className="font-medium tabular">
          {deal.value > 0 ? (
            formatMoney(deal.value, boot.workspace.currency)
          ) : (
            <span className="text-subtle">No value</span>
          )}
        </span>
        {deal.expectedCloseDate && (
          <span className={cn("tabular", due === "overdue" ? "text-danger" : "text-muted")}>
            {due === "overdue" && <span className="sr-only">Overdue: </span>}
            {formatDue(deal.expectedCloseDate)}
          </span>
        )}
        {owner && <Avatar name={owner.name} className="ml-auto" />}
      </div>
    </>
  );
}

const cardClass = "rounded-md border border-line bg-surface p-2.5 text-left";

/**
 * One deal on the board. The card is one control: a click or Enter opens the deal, a drag or Space moves it.
 * The card has no link inside, because a control in a control does not work with a screen reader.
 */
function Card({ deal, disabled }: { deal: Deal; disabled: boolean }) {
  const navigate = useNavigate();
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: deal.id,
    disabled,
  });
  const open = () => void navigate({ to: recordPath("deal", deal.id) });
  return (
    <li
      onKeyDown={(event) => {
        if (event.key === "Enter" && !isDragging) open();
      }}
    >
      <div
        ref={setNodeRef}
        style={{ transform: CSS.Translate.toString(transform), transition }}
        {...attributes}
        {...listeners}
        aria-roledescription="deal"
        onClick={open}
        className={cn(
          cardClass,
          "cursor-pointer touch-manipulation hover:border-line-strong",
          isDragging && "opacity-40",
        )}
      >
        <CardBody deal={deal} />
      </div>
    </li>
  );
}

function Column({
  stage,
  ids,
  deals,
  pipelineId,
  canWrite,
}: {
  stage: Stage;
  ids: string[];
  deals: Map<string, Deal>;
  pipelineId: string;
  canWrite: boolean;
}) {
  const boot = useBoot();
  const { setNodeRef, isOver } = useDroppable({ id: stage.id });
  const total = ids.reduce((sum, id) => sum + (deals.get(id)?.value ?? 0), 0);
  return (
    <section
      aria-label={`${stage.name}, ${ids.length} deals`}
      className="flex max-h-full snap-center flex-col rounded-lg bg-fill max-md:w-[82vw] max-md:shrink-0 md:max-w-[380px] md:min-w-[272px] md:flex-1 md:basis-0"
    >
      <header className="flex h-10 shrink-0 items-center gap-2 pr-1.5 pl-3">
        <h2 className="min-w-0 truncate text-sm font-semibold">{stage.name}</h2>
        <span className="text-xs text-muted tabular">{ids.length}</span>
        <span className="ml-auto text-xs font-medium text-muted tabular">
          {total > 0 && formatMoney(total, boot.workspace.currency, true)}
        </span>
        {canWrite && (
          <IconButton
            label={`New deal in ${stage.name}`}
            onClick={() => openCreate("deal", { pipelineId, stageId: stage.id })}
            className="size-6 max-md:size-9"
          >
            <Plus className="size-4" />
          </IconButton>
        )}
      </header>
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        <ul
          ref={setNodeRef}
          className={cn(
            "min-h-16 flex-1 space-y-1.5 overflow-y-auto rounded-b-lg px-1.5 pb-1.5 scroll-thin",
            isOver && "bg-fill-strong",
          )}
        >
          {ids.map((id) => {
            const deal = deals.get(id);
            return deal ? <Card key={id} deal={deal} disabled={!canWrite} /> : null;
          })}
        </ul>
      </SortableContext>
    </section>
  );
}

/**
 * The open deals of one pipeline, one column for each stage.
 * A drag moves a deal to a stage and to a place in the stage. One drag writes one row.
 * Keyboard: focus a deal, press Space, move with the arrow keys, press Space again.
 */
export function Board({ pipeline }: { pipeline: Pipeline }) {
  const boot = useBoot();
  const update = useUpdateRecord("deal");
  const board = useQuery({
    queryKey: keys.board(pipeline.id),
    queryFn: ({ signal }) => apiGet<BoardData>(`/pipelines/${pipeline.id}/board`, undefined, signal),
  });
  const data = board.data;
  const deals = useMemo(() => new Map((data?.deals ?? []).map((deal) => [deal.id, deal])), [data]);
  const [columns, setColumns] = useState<Columns>({});
  const [dragging, setDragging] = useState<string | null>(null);
  const before = useRef<Columns>({});

  // The server data is the source. A drag works on a local copy until the drop.
  useEffect(() => {
    if (data && dragging === null) setColumns(toColumns(data.pipeline, data.deals));
  }, [data, dragging]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 8 } }),
    // Space picks up a deal. Enter stays free: it opens the deal.
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
      keyboardCodes: { start: ["Space"], cancel: ["Escape"], end: ["Space", "Enter"] },
    }),
  );

  const columnOf = (id: UniqueIdentifier | undefined): string | undefined => {
    if (id === undefined) return undefined;
    const key = String(id);
    if (key in columns) return key;
    return Object.keys(columns).find((stageId) => columns[stageId]?.includes(key));
  };
  const stageName = (id: UniqueIdentifier | undefined) => boot.stageById(columnOf(id))?.name ?? "a stage";
  const dealName = (id: UniqueIdentifier) => deals.get(String(id))?.name ?? "the deal";

  const onDragOver = ({ active, over }: DragOverEvent) => {
    const from = columnOf(active.id);
    const to = columnOf(over?.id);
    if (!from || !to || from === to || !over) return;
    setColumns((current) => {
      const source = (current[from] ?? []).filter((id) => id !== active.id);
      const target = [...(current[to] ?? [])];
      const at = target.indexOf(String(over.id));
      target.splice(at === -1 ? target.length : at, 0, String(active.id));
      return { ...current, [from]: source, [to]: target };
    });
  };

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    const id = String(active.id);
    setDragging(null);
    const column = columnOf(id);
    const deal = deals.get(id);
    if (!over || !column || !deal) {
      setColumns(before.current);
      return;
    }
    let order = columns[column] ?? [];
    const from = order.indexOf(id);
    const to = order.indexOf(String(over.id));
    if (to !== -1 && to !== from) order = arrayMove(order, from, to);
    setColumns((current) => ({ ...current, [column]: order }));

    const at = order.indexOf(id);
    const start = before.current[column] ?? [];
    if (column === deal.stageId && start.indexOf(id) === at) return;
    const prev = deals.get(order[at - 1] ?? "")?.position;
    const next = deals.get(order[at + 1] ?? "")?.position;
    const position =
      prev !== undefined && next !== undefined
        ? (prev + next) / 2
        : prev !== undefined
          ? prev + 1
          : next !== undefined
            ? next - 1
            : 1;
    update.mutate({ id, patch: { stageId: column, position }, optimistic: { stageId: column, position } });
  };

  if (board.isPending) {
    return (
      <div className="flex justify-center py-16">
        <Spinner />
      </div>
    );
  }
  if (board.isError) {
    return (
      <EmptyState
        title="The board did not load"
        action={<Button onClick={() => void board.refetch()}>Try again</Button>}
      >
        {board.error.message}
      </EmptyState>
    );
  }
  const stages = board.data.pipeline.stages;
  const active = dragging ? deals.get(dragging) : undefined;

  return (
    <div className="flex h-full flex-col">
      {board.data.truncated && (
        <p
          role="status"
          className="shrink-0 border-b border-line bg-warning-soft px-5 py-1.5 text-sm text-warning"
        >
          The board shows the first 1,000 open deals of this pipeline. Use the table to see all deals.
        </p>
      )}
      <DndContext
        sensors={sensors}
        collisionDetection={closestCorners}
        onDragStart={({ active: item }) => {
          before.current = columns;
          setDragging(String(item.id));
        }}
        onDragOver={onDragOver}
        onDragEnd={onDragEnd}
        onDragCancel={() => {
          setDragging(null);
          setColumns(before.current);
        }}
        accessibility={{
          screenReaderInstructions: {
            draggable:
              "Press Enter to open the deal. To move the deal, press Space. Use the arrow keys to move it between stages and places. Press Space again to drop it, or Escape to cancel.",
          },
          announcements: {
            onDragStart: ({ active: item }) => `Picked up ${dealName(item.id)} in ${stageName(item.id)}.`,
            onDragOver: ({ active: item, over }) =>
              over ? `${dealName(item.id)} is over ${stageName(over.id)}.` : undefined,
            onDragEnd: ({ active: item, over }) =>
              over
                ? `Dropped ${dealName(item.id)} in ${stageName(over.id)}.`
                : `${dealName(item.id)} went back.`,
            onDragCancel: ({ active: item }) => `Cancelled. ${dealName(item.id)} went back.`,
          },
        }}
      >
        <div className="flex min-h-0 flex-1 snap-x snap-mandatory items-start gap-3 overflow-x-auto p-4 scroll-thin md:snap-none md:px-5">
          {stages.map((stage) => (
            <Column
              key={stage.id}
              stage={stage}
              ids={columns[stage.id] ?? []}
              deals={deals}
              pipelineId={pipeline.id}
              canWrite={boot.canWrite}
            />
          ))}
        </div>
        {/* No rotation on the overlay: the keyboard sensor compares its left edge with the cards of each stage. */}
        <DragOverlay dropAnimation={null}>
          {active && (
            <div className={cn(cardClass, "w-full cursor-grabbing border-line-strong shadow-pop")}>
              <CardBody deal={active} />
            </div>
          )}
        </DragOverlay>
      </DndContext>
    </div>
  );
}
