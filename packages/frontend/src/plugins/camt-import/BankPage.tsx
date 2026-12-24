// The Bank page: what came out of the imported files and is not on an invoice
// or an expense yet, with a suggestion for each payment, and what is done.

import { FileUp, Landmark, MoreHorizontal, Receipt, RotateCcw, Trash2 } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { EmptyState } from "@/components/shared/EmptyState";
import { ListToolbar, PageAction, PageHeader } from "@/components/shared/ListPage";
import { OverflowTabsList } from "@/components/shared/OverflowTabsList";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { NativeSelect } from "@/components/ui/native-select";
import { Tabs } from "@/components/ui/tabs";
import { useCan } from "@/hooks/use-can";
import { useTranslation } from "@/i18n";
import { formatApiError } from "@/lib/format-api-error";
import { cn, formatCurrency, formatDate } from "@/lib/utils";
import type { ExpenseDraft } from "@/pages/ExpenseForm";
import { type BankFile, type BankTransaction, bankApi, type TransactionList } from "./api";
import { BookDialog } from "./BookDialog";
import { ImportDialog } from "./ImportDialog";

const TABS = {
  open: { state: "open", direction: "in" },
  out: { state: "open", direction: "out" },
  booked: { state: "booked" },
  ignored: { state: "ignored" },
} as const;
type Tab = keyof typeof TABS;

export default function BankPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [tab, setTab] = useState<Tab>("open");
  const [fileId, setFileId] = useState("");
  const [page, setPage] = useState(1);
  const [files, setFiles] = useState<BankFile[] | null>(null);
  const [list, setList] = useState<(TransactionList & { tab: Tab }) | null>(null);
  const [version, setVersion] = useState(0);
  const [importing, setImporting] = useState(false);
  const [booking, setBooking] = useState<BankTransaction | null>(null);
  const [deleting, setDeleting] = useState(false);
  const refresh = useCallback(() => setVersion((v) => v + 1), []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: version asks for a fresh list
  useEffect(() => {
    let stale = false;
    Promise.all([
      bankApi.transactions({ ...TABS[tab], file_id: fileId || undefined, page }),
      bankApi.files(),
    ])
      .then(([transactions, all]) => {
        if (stale) return;
        // The last row of the last page is gone.
        if (page > 1 && !transactions.items.length) return setPage(page - 1);
        setList({ ...transactions, tab });
        setFiles(all);
      })
      .catch((err: unknown) => !stale && toast.error(formatApiError(err, t)));
    return () => {
      stale = true;
    };
  }, [tab, fileId, page, version, t]);

  const run = async (action: Promise<unknown>, done?: string) => {
    try {
      await action;
      if (done) toast.success(done);
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    }
    refresh();
  };

  // Back from the expense form, with the expense that was saved for a booking.
  const [madeFor, made] = [params.get("for"), params.get("expense")];
  // biome-ignore lint/correctness/useExhaustiveDependencies: once for each expense that comes back
  useEffect(() => {
    if (!madeFor || !made) return;
    setTab("out");
    setParams({}, { replace: true });
    run(bankApi.link(madeFor, { expense_id: made }));
  }, [madeFor, made]);

  const makeExpense = ({ id, date, amount, currency, name, texts }: BankTransaction) => {
    const draft: ExpenseDraft = {
      fields: {
        vendor: (name ?? "").slice(0, 255),
        description: texts.join("\n"),
        expense_date: date,
        currency,
      },
      total: -amount,
      returnTo: `/bank-import?for=${id}&expense=`,
    };
    navigate("/expenses/new", { state: { draft } });
  };

  const show = (next: Tab) => {
    setTab(next);
    setPage(1);
  };
  const actions = {
    book: setBooking,
    makeExpense,
    link: ({ id, entered }: BankTransaction) =>
      entered &&
      run(
        bankApi.link(
          id,
          entered.kind === "payment" ? { payment_id: entered.id } : { expense_id: entered.id },
        ),
        t("bank_import.linked"),
      ),
    ignore: ({ id }: BankTransaction) => run(bankApi.ignore(id), t("bank_import.ignored")),
    reopen: ({ id }: BankTransaction) => run(bankApi.reopen(id)),
  };

  const chosenFile = files?.find((file) => file.id === fileId);
  const fileName = ({ name, account, from, to }: BankFile) =>
    [name, account, from === to ? formatDate(from) : `${formatDate(from)} - ${formatDate(to)}`]
      .filter(Boolean)
      .join(" · ");
  const shown = list?.tab === tab ? list : null;

  return (
    <div className="space-y-4">
      <PageHeader title={t("bank_import.title")}>
        <PageAction
          icon={FileUp}
          label={t("bank_import.import_file")}
          onClick={() => setImporting(true)}
        />
      </PageHeader>

      <Tabs value={tab} onValueChange={(value) => show(value as Tab)}>
        <OverflowTabsList
          tabs={(Object.keys(TABS) as Tab[]).map((value) => ({
            value,
            label: t(`bank_import.tab.${value}`),
            count: value === "open" ? list?.open.in : value === "out" ? list?.open.out : undefined,
          }))}
          value={tab}
          onValueChange={(value) => show(value as Tab)}
          moreLabel={t("common.more")}
        />
      </Tabs>

      <div className="table-panel">
        {!!files?.length && (
          <ListToolbar>
            <NativeSelect
              className="w-auto max-w-full min-w-0 max-sm:flex-1"
              aria-label={t("bank_import.file")}
              value={fileId}
              onChange={(e) => {
                setFileId(e.target.value);
                setPage(1);
              }}
            >
              <option value="">{t("bank_import.all_files")}</option>
              {files.map((file) => (
                <option key={file.id} value={file.id}>
                  {fileName(file)}
                </option>
              ))}
            </NativeSelect>
            {chosenFile && (
              <Button variant="outline" onClick={() => setDeleting(true)}>
                <Trash2 className="h-4 w-4" />
                <span className="max-sm:sr-only">{t("bank_import.delete_file")}</span>
              </Button>
            )}
          </ListToolbar>
        )}
        {shown && files && !shown.items.length && (
          <EmptyState
            icon={Landmark}
            {...(files.length
              ? {
                  title: t(`bank_import.empty.${tab}`),
                  description:
                    tab === "out" || tab === "open"
                      ? t(`bank_import.empty.${tab}_description`)
                      : undefined,
                }
              : {
                  title: t("bank_import.empty.first"),
                  description: t("bank_import.empty.first_description"),
                  actionLabel: t("bank_import.import_file"),
                  onAction: () => setImporting(true),
                })}
          />
        )}
        {!!shown?.items.length && (
          <ul className="divide-y">
            {shown.items.map((item) => (
              <Row key={item.id} item={item} actions={actions} />
            ))}
          </ul>
        )}
      </div>

      {shown && shown.totalPages > 1 && (
        <div className="flex items-center justify-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={page <= 1}
            onClick={() => setPage(page - 1)}
          >
            {t("common.previous")}
          </Button>
          <span className="text-sm text-muted-foreground">
            {t("common.page_of", { page: String(page), total: String(shown.totalPages) })}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={page >= shown.totalPages}
            onClick={() => setPage(page + 1)}
          >
            {t("common.next")}
          </Button>
        </div>
      )}

      {importing && (
        <ImportDialog
          onClose={() => setImporting(false)}
          onImported={() => {
            setFileId("");
            show("open");
            refresh();
          }}
        />
      )}
      {booking && (
        <BookDialog
          transaction={booking}
          onClose={() => setBooking(null)}
          onBooked={() => {
            setBooking(null);
            refresh();
          }}
        />
      )}
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={t("bank_import.delete_title")}
        description={t("bank_import.delete_description")}
        confirmLabel={t("bank_import.delete_file")}
        variant="destructive"
        onConfirm={async () => {
          setDeleting(false);
          setFileId("");
          setPage(1);
          await run(bankApi.deleteFile(fileId), t("bank_import.file_deleted"));
        }}
      />
    </div>
  );
}

type Actions = Record<
  "book" | "makeExpense" | "link" | "ignore" | "reopen",
  (item: BankTransaction) => void
>;

function Row({ item, actions }: { item: BankTransaction; actions: Actions }) {
  const { t } = useTranslation();
  const can = useCan();
  const { amount, currency, date, name, account, texts, state } = item;
  const details = name ? texts : texts.slice(1);
  const incoming = amount > 0;

  return (
    <li className="grid gap-x-4 gap-y-2 px-3 py-3 text-sm sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_14rem] sm:items-center">
      <div className="flex min-w-0 items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-medium [overflow-wrap:anywhere]">
            {name ?? texts[0] ?? t("bank_import.no_details")}
          </p>
          <p className="line-clamp-2 text-xs text-muted-foreground [overflow-wrap:anywhere]">
            {[formatDate(date), account, ...details].filter(Boolean).join(" · ")}
          </p>
        </div>
        <span
          className={cn(
            "shrink-0 font-semibold tabular-nums",
            incoming && state !== "ignored" && "text-success",
          )}
        >
          {formatCurrency(amount, currency)}
        </span>
      </div>

      <div className="min-w-0 text-xs text-muted-foreground">
        <Purpose item={item} onLink={() => actions.link(item)} />
      </div>

      <div className="flex items-center justify-end gap-1 max-sm:justify-start">
        {state === "open" && (
          <>
            {incoming ? (
              <Button
                size="sm"
                variant={item.suggestion ? "default" : "outline"}
                onClick={() => actions.book(item)}
              >
                {t(item.suggestion ? "invoices.record_payment" : "bank_import.choose_invoice")}
              </Button>
            ) : (
              can("expenses", "create") && (
                <Button size="sm" variant="outline" onClick={() => actions.makeExpense(item)}>
                  <Receipt className="h-4 w-4" />
                  {t("bank_import.make_expense")}
                </Button>
              )
            )}
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button variant="ghost" size="icon-sm" aria-label={t("invoices.more_actions")}>
                    <MoreHorizontal className="h-4 w-4" />
                  </Button>
                }
              />
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => actions.ignore(item)}>
                  {t("bank_import.ignore")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        )}
        {state === "ignored" && (
          <Button size="sm" variant="ghost" onClick={() => actions.reopen(item)}>
            <RotateCcw className="h-4 w-4" />
            {t("bank_import.take_back")}
          </Button>
        )}
      </div>
    </li>
  );
}

const invoiceLink = (id: string, number: string) => (
  <Link to={`/invoices/${id}`} className="font-medium text-foreground hover:underline">
    {number}
  </Link>
);

/** What a booking is for, or may be for. */
function Purpose({ item, onLink }: { item: BankTransaction; onLink: () => void }): ReactNode {
  const { t } = useTranslation();
  const { invoices, expense, suggestion, entered, currency } = item;
  if (item.state === "booked") {
    return (
      <>
        {invoices.map((invoice, i) => (
          <span key={invoice.id}>
            {i > 0 && ", "}
            {invoiceLink(invoice.id, invoice.invoice_number)}
            {invoices.length > 1 && ` (${formatCurrency(invoice.amount, currency)})`}
          </span>
        ))}
        {expense && (
          <Link
            to={`/expenses/${expense.id}`}
            className="font-medium text-foreground hover:underline"
          >
            {t("bank_import.expense", { label: expense.label ?? "" })}
          </Link>
        )}
      </>
    );
  }
  if (item.state !== "open") return null;
  return (
    <>
      {suggestion && (
        <p>
          {suggestion.invoices.map((invoice, i) => (
            <span key={invoice.id}>
              {i > 0 && ", "}
              {invoiceLink(invoice.id, invoice.invoice_number)}
            </span>
          ))}
          {suggestion.invoices[0].customer_name && ` · ${suggestion.invoices[0].customer_name}`}
          <span className="block">{t(`bank_import.reason.${suggestion.reason}`)}</span>
        </p>
      )}
      {entered && (
        <p>
          {t(`bank_import.entered_${entered.kind}`, {
            label: entered.label ?? "",
            date: formatDate(entered.date),
          })}{" "}
          <Button variant="link" size="xs" className="h-auto px-0" onClick={onLink}>
            {t("bank_import.same_money")}
          </Button>
        </p>
      )}
    </>
  );
}
