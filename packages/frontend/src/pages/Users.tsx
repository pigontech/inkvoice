import { Pencil, Plus, Send, ShieldCheck, Trash2 } from "lucide-react";
import { useCallback, useEffect, useId, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { api } from "@/api/client";
import { BatchActionToolbar } from "@/components/shared/BatchActionToolbar";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { FormDialog } from "@/components/shared/FormDialog";
import { FormField } from "@/components/shared/FormField";
import { PasswordInput } from "@/components/shared/PasswordInput";
import {
  SortableColumnHeader,
  type SortState,
  sortData,
} from "@/components/shared/SortableColumnHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { usePlural } from "@/hooks/use-plural";
import { useDirty } from "@/hooks/use-unsaved-changes";
import { useTranslation } from "@/i18n";
import { formatApiError } from "@/lib/format-api-error";
import { isOwner, ROLES, type Role, roleDescription, roleName, userRole } from "@/lib/roles";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/stores/auth.store";

export default function Users() {
  const { t } = useTranslation();
  const plural = usePlural();
  const [users, setUsers] = useState<any[]>([]);
  const [editingUser, setEditingUser] = useState<any>(null);
  const [creating, setCreating] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [sort, setSort] = useState<SortState | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState<{ open: boolean; id: string | null }>({
    open: false,
    id: null,
  });
  const [batchAction, setBatchAction] = useState<{ action: string; label: string } | null>(null);
  const [actionLoading, setActionLoading] = useState(false);
  // Invites need email sending and a public address, as reset links do.
  const [canInvite, setCanInvite] = useState(false);
  const [inviting, setInviting] = useState<string | null>(null);
  const currentUser = useAuthStore((s) => s.user);
  // Owners' accounts are the owners' business: an Admin sees them, but can't
  // change, sign out or remove them (the server refuses it too).
  const actorIsOwner = isOwner(currentUser);
  const canChange = (u: any) => actorIsOwner || !(u.is_admin || u.role === "Owner");

  const fetchUsers = useCallback(async () => {
    const res = await api.listUsers();
    setUsers(res.data);
  }, []);

  useEffect(() => {
    fetchUsers();
  }, [fetchUsers]);
  useEffect(() => {
    api
      .getPublicConfig()
      .then((res) => setCanInvite(res.data.auth?.password_reset === true))
      .catch(() => {});
  }, []);

  const resendInvite = async (user: { id: string }) => {
    setInviting(user.id);
    try {
      const res = await api.inviteUser(user.id);
      toast.success(t("users.invite_sent", { email: res.data.email }));
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setInviting(null);
    }
  };
  useEffect(() => {
    setSelected(new Set());
  }, []);

  const sorted = sortData(users, sort);
  const selectableIds = sorted
    .filter((u: any) => u.id !== currentUser?.id && canChange(u))
    .map((u: any) => u.id);
  const allSelected =
    selectableIds.length > 0 && selectableIds.every((id: string) => selected.has(id));
  const someSelected = selectableIds.some((id: string) => selected.has(id));

  const toggleSelect = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  };
  const toggleAll = () => {
    if (allSelected) setSelected(new Set());
    else setSelected(new Set(selectableIds));
  };
  const handleSort = (key: string, direction: "asc" | "desc" | null) => {
    setSort(direction ? { key, direction } : null);
  };

  const handleDelete = async () => {
    if (!deleteConfirm.id) return;
    setActionLoading(true);
    try {
      await api.deleteUser(deleteConfirm.id);
      toast.success(t("users.user_deleted"));
      fetchUsers();
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setActionLoading(false);
      setDeleteConfirm({ open: false, id: null });
    }
  };

  const executeBatch = async () => {
    if (!batchAction) return;
    setActionLoading(true);
    try {
      const res = await api.batchUsers(Array.from(selected), batchAction.action);
      if (res.data.succeeded > 0) toast.success(plural("users.batch_updated", res.data.succeeded));
      if (res.data.failed > 0) toast.error(plural("users.batch_update_failed", res.data.failed));
      setSelected(new Set());
      fetchUsers();
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setActionLoading(false);
      setBatchAction(null);
    }
  };

  const roleBadge = (u: any) => (
    <Badge variant={userRole(u) === "Owner" ? "default" : "secondary"} title={t("users.role")}>
      {roleName(userRole(u), t)}
    </Badge>
  );

  const statusBadge = (u: any) =>
    !!u.invited && !!u.is_active ? (
      <Badge
        variant="secondary"
        className="border-transparent bg-warning-soft text-warning"
        title={t("users.status_invited_hint")}
      >
        {t("users.status_invited")}
      </Badge>
    ) : (
      <Badge
        variant={u.is_active ? "default" : "secondary"}
        className={u.is_active ? "border-transparent bg-success-soft text-success" : ""}
      >
        {u.is_active ? t("common.active") : t("common.inactive")}
      </Badge>
    );

  const twoFactorMark = (u: any) =>
    !!u.two_factor && (
      <span
        role="img"
        aria-label={t("two_factor.turned_on")}
        title={t("two_factor.turned_on")}
        className="inline-flex shrink-0 text-success"
      >
        <ShieldCheck className="h-4 w-4" />
      </span>
    );

  const rowActions = (u: any) =>
    canChange(u) && (
      <div className="flex shrink-0 gap-1">
        {!!u.invited && canInvite && u.email && (
          <Button
            variant="ghost"
            size="icon"
            aria-label={t("users.resend_invite")}
            title={t("users.resend_invite")}
            disabled={inviting === u.id}
            onClick={() => resendInvite(u)}
          >
            <Send className="h-4 w-4" />
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon"
          aria-label={t("common.edit")}
          onClick={() => setEditingUser(u)}
        >
          <Pencil className="h-4 w-4" />
        </Button>
        {u.id !== currentUser?.id && (
          <Button
            variant="ghost"
            size="icon"
            aria-label={t("common.delete")}
            onClick={() => setDeleteConfirm({ open: true, id: u.id })}
          >
            <Trash2 className="h-4 w-4" />
          </Button>
        )}
      </div>
    );

  const userSummary = (u: any) => (
    <>
      <span className="block truncate font-medium leading-6">{u.display_name || u.username}</span>
      {(u.display_name || u.email) && (
        <span className="block truncate text-sm text-muted-foreground">
          {[u.display_name ? u.username : null, u.email].filter(Boolean).join(" · ")}
        </span>
      )}
      <span className="flex flex-wrap gap-1.5 pt-0.5">
        {roleBadge(u)}
        {statusBadge(u)}
        {twoFactorMark(u)}
      </span>
    </>
  );

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-[22px] leading-[30px] font-semibold tracking-[-0.01em]">
          {t("users.title")}
        </h1>
        <Button onClick={() => setCreating(true)}>
          <Plus className="h-4 w-4 mr-2" /> {t("users.add_user")}
        </Button>
      </div>

      <BatchActionToolbar selectedCount={selected.size} onClear={() => setSelected(new Set())}>
        <Button
          size="xs"
          variant="destructive"
          onClick={() => setBatchAction({ action: "delete", label: t("common.delete") })}
        >
          {t("common.delete")}
        </Button>
        <Button
          size="xs"
          variant="outline"
          onClick={() => setBatchAction({ action: "activate", label: t("users.activate") })}
        >
          {t("users.activate")}
        </Button>
        <Button
          size="xs"
          variant="outline"
          onClick={() => setBatchAction({ action: "deactivate", label: t("users.deactivate") })}
        >
          {t("users.deactivate")}
        </Button>
      </BatchActionToolbar>

      <div className="table-panel max-sm:hidden">
        <Table>
          <TableHeader>
            <TableRow>
              <TableCell className="w-10" onClick={(e) => e.stopPropagation()}>
                <Checkbox
                  checked={allSelected}
                  aria-label={t("common.select_all_rows")}
                  indeterminate={someSelected && !allSelected}
                  onCheckedChange={toggleAll}
                />
              </TableCell>
              <SortableColumnHeader
                label={t("users.username")}
                sortKey="username"
                currentSort={sort}
                onSort={handleSort}
              />
              <SortableColumnHeader
                label={t("users.display_name")}
                sortKey="display_name"
                currentSort={sort}
                onSort={handleSort}
              />
              <SortableColumnHeader
                label={t("users.email")}
                sortKey="email"
                currentSort={sort}
                onSort={handleSort}
              />
              <SortableColumnHeader
                label={t("users.role")}
                sortKey="is_admin"
                currentSort={sort}
                onSort={handleSort}
              />
              <SortableColumnHeader
                label={t("users.status")}
                sortKey="is_active"
                currentSort={sort}
                onSort={handleSort}
              />
              <TableCell className="w-[120px] font-medium text-sm text-muted-foreground">
                {t("common.actions")}
              </TableCell>
            </TableRow>
          </TableHeader>
          <TableBody>
            {sorted.map((u: any) => (
              <TableRow
                key={u.id}
                data-state={selected.has(u.id) ? "selected" : undefined}
                className={cn(
                  canChange(u) && "cursor-pointer hover:bg-accent/50 transition-colors",
                )}
                title={canChange(u) ? undefined : t("users.owner_only")}
                onClick={canChange(u) ? () => setEditingUser(u) : undefined}
              >
                <TableCell className="w-10" onClick={(e) => e.stopPropagation()}>
                  {u.id !== currentUser?.id && canChange(u) && (
                    <Checkbox
                      checked={selected.has(u.id)}
                      aria-label={t("common.select_row", { name: u.display_name || u.username })}
                      onCheckedChange={() => toggleSelect(u.id)}
                    />
                  )}
                </TableCell>
                <TableCell className="font-medium">
                  <span className="flex items-center gap-1.5">
                    {u.username}
                    {twoFactorMark(u)}
                  </span>
                </TableCell>
                <TableCell>{u.display_name || "-"}</TableCell>
                <TableCell>{u.email || "-"}</TableCell>
                <TableCell>{roleBadge(u)}</TableCell>
                <TableCell>{statusBadge(u)}</TableCell>
                <TableCell onClick={(e) => e.stopPropagation()}>{rowActions(u)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      {/* On phones each user is a card: the table would cut off its columns. */}
      <ul aria-label={t("users.title")} className="table-panel divide-y divide-border sm:hidden">
        {sorted.map((u: any) => (
          <li
            key={u.id}
            className={cn("flex items-start gap-3 p-3", selected.has(u.id) && "bg-brand-soft")}
          >
            {/* No column when nobody can be picked, such as the owner alone. */}
            {selectableIds.length > 0 && (
              <div className="flex h-6 w-4 shrink-0 items-center">
                {u.id !== currentUser?.id && canChange(u) && (
                  <Checkbox
                    checked={selected.has(u.id)}
                    aria-label={t("common.select_row", { name: u.display_name || u.username })}
                    onCheckedChange={() => toggleSelect(u.id)}
                  />
                )}
              </div>
            )}
            {canChange(u) ? (
              <button
                type="button"
                className="min-w-0 flex-1 space-y-1 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                onClick={() => setEditingUser(u)}
              >
                {userSummary(u)}
              </button>
            ) : (
              <div className="min-w-0 flex-1 space-y-1">
                {userSummary(u)}
                <span className="block text-xs text-muted-foreground">{t("users.owner_only")}</span>
              </div>
            )}
            {rowActions(u)}
          </li>
        ))}
      </ul>

      {(creating || editingUser) && (
        <UserFormDialog
          user={editingUser}
          canInvite={canInvite}
          onClose={() => {
            setEditingUser(null);
            setCreating(false);
          }}
          onSave={() => {
            setEditingUser(null);
            setCreating(false);
            fetchUsers();
          }}
          onTwoFactorOff={fetchUsers}
        />
      )}

      <ConfirmDialog
        open={deleteConfirm.open}
        onOpenChange={(open) => {
          if (!open) setDeleteConfirm({ open: false, id: null });
        }}
        title={t("users.delete_title")}
        description={t("users.delete_description")}
        confirmLabel={t("common.delete")}
        variant="destructive"
        onConfirm={handleDelete}
        loading={actionLoading}
      />

      <ConfirmDialog
        open={!!batchAction}
        onOpenChange={(open) => {
          if (!open) setBatchAction(null);
        }}
        title={plural("users.batch_action_title", selected.size, {
          action: batchAction?.label ?? "",
        })}
        description={
          batchAction?.action === "delete"
            ? t("users.batch_delete_description")
            : t("users.batch_confirm", { action: batchAction?.label.toLowerCase() ?? "" })
        }
        confirmLabel={batchAction?.label || t("common.confirm")}
        variant={batchAction?.action === "delete" ? "destructive" : "default"}
        onConfirm={executeBatch}
        loading={actionLoading}
      />
    </div>
  );
}

type PasswordMode = "invite" | "password";

function UserFormDialog({
  user,
  canInvite,
  onClose,
  onSave,
  onTwoFactorOff,
}: {
  user: any;
  /** Whether a new user can be emailed an invite instead of given a password. */
  canInvite: boolean;
  onClose: () => void;
  onSave: () => void;
  onTwoFactorOff: () => void;
}) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<PasswordMode>(!user && canInvite ? "invite" : "password");
  const invite = !user && canInvite && mode === "invite";
  const passwordNoteId = useId();
  const adoptSessionToken = useAuthStore((s) => s.adoptSessionToken);
  // Only an owner makes someone an owner.
  const actorIsOwner = useAuthStore((s) => isOwner(s.user));
  const currentUserId = useAuthStore((s) => s.user?.id);
  const [form, setForm] = useState({
    username: user?.username || "",
    email: user?.email || "",
    display_name: user?.display_name || "",
    password: "",
    is_admin: user?.is_admin ? 1 : 0,
    is_active: user?.is_active ?? 1,
    role: userRole(user),
  });
  const [loading, setLoading] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const { dirty } = useDirty(form);

  const validate = useCallback(
    (f: typeof form): Record<string, string> => {
      const newErrors: Record<string, string> = {};
      if (!f.username.trim()) newErrors.username = t("users.username_required");
      if (f.username.length > 50) newErrors.username = t("users.username_max");
      if (f.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email))
        newErrors.email = t("users.email_invalid");
      if (invite && !f.email.trim()) newErrors.email = t("users.invite_email_required");
      if (!invite) {
        // The server takes 12 characters at least.
        if (!user && !f.password) newErrors.password = t("users.password_required");
        else if (f.password && f.password.length < 12)
          newErrors.password = t("auth.password_too_short");
      }
      return newErrors;
    },
    [user, invite, t],
  );

  useEffect(() => {
    if (hasSubmitted) {
      setErrors(validate(form));
    }
  }, [form, hasSubmitted, validate]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setHasSubmitted(true);
    const errs = validate(form);
    setErrors(errs);
    if (Object.keys(errs).length > 0) return;
    setLoading(true);
    try {
      if (user) {
        const data: any = { ...form };
        if (!data.password) delete data.password;
        const res = await api.updateUser(user.id, data);
        // Changing your own password ends your sessions; the server hands this
        // browser a replacement so it stays signed in.
        if (res.data?.session_token) adoptSessionToken(res.data.session_token);
        toast.success(t("users.user_updated"));
      } else if (invite) {
        const { password: _unused, ...rest } = form;
        const res = await api.createUser({ ...rest, invite: true });
        if (res.data?.invite_sent) toast.success(t("users.invite_sent", { email: form.email }));
        else toast.warning(t("users.invite_not_sent"));
      } else {
        await api.createUser(form);
        toast.success(t("users.user_created"));
      }
      onSave();
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setLoading(false);
    }
  };

  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} dirty={dirty && !loading}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{user ? t("users.edit_user") : t("users.new_user")}</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4" noValidate>
          <FormField label={t("users.username")} error={errors.username} required>
            <Input
              value={form.username}
              onChange={(e) => setForm({ ...form, username: e.target.value })}
              aria-invalid={!!errors.username}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
            />
          </FormField>
          <div className="grid grid-cols-2 gap-4">
            <FormField label={t("users.display_name")}>
              <Input
                value={form.display_name}
                onChange={(e) => setForm({ ...form, display_name: e.target.value })}
              />
            </FormField>
            <FormField label={t("users.email")} error={errors.email} required={invite}>
              <Input
                type="email"
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                aria-invalid={!!errors.email}
              />
            </FormField>
          </div>
          {!user && canInvite ? (
            <FormField label={t("users.password")} group>
              <Tabs value={mode} onValueChange={(value) => setMode(value as PasswordMode)}>
                <TabsList className="w-full">
                  <TabsTrigger value="invite" className="flex-1">
                    {t("users.mode_invite")}
                  </TabsTrigger>
                  <TabsTrigger value="password" className="flex-1">
                    {t("users.mode_password")}
                  </TabsTrigger>
                </TabsList>
                <TabsContent value="invite">
                  <p className="text-xs text-muted-foreground">{t("users.mode_invite_desc")}</p>
                </TabsContent>
                <TabsContent value="password" className="space-y-1.5">
                  {/* The group's label names this field too. */}
                  <PasswordInput
                    value={form.password}
                    autoComplete="new-password"
                    aria-label={t("users.password")}
                    aria-describedby={passwordNoteId}
                    aria-invalid={!!errors.password}
                    onChange={(e) => setForm({ ...form, password: e.target.value })}
                  />
                  <p
                    id={passwordNoteId}
                    className={cn(
                      "text-xs",
                      errors.password ? "text-destructive" : "text-muted-foreground",
                    )}
                  >
                    {errors.password || t("auth.password_hint")}
                  </p>
                </TabsContent>
              </Tabs>
            </FormField>
          ) : (
            <div className="space-y-1.5">
              <PasswordField
                label={user ? t("users.new_password") : t("users.password")}
                hint={user ? t("users.new_password_hint") : undefined}
                value={form.password}
                error={errors.password}
                required={!user}
                onChange={(password) => setForm({ ...form, password })}
              />
              {!user && (
                <p className="text-xs text-muted-foreground">
                  {t("users.invite_needs_email")}{" "}
                  <Link
                    to="/settings/email"
                    className="font-medium text-foreground underline-offset-4 hover:underline"
                  >
                    {t("users.invite_needs_email_link")}
                  </Link>
                </p>
              )}
            </div>
          )}
          <RolePicker
            value={form.role}
            onChange={(role) => setForm({ ...form, role, is_admin: role === "Owner" ? 1 : 0 })}
            locked={form.role === "Owner" && user?.role === "Owner"}
            offerOwner={actorIsOwner}
          />
          <div className="flex gap-4">
            <label className="flex items-center gap-2">
              <Checkbox
                checked={!!form.is_active}
                onCheckedChange={(checked) => setForm({ ...form, is_active: checked ? 1 : 0 })}
              />
              <span className="text-sm">{t("users.active_label")}</span>
            </label>
          </div>
          {!!user?.two_factor && user.id !== currentUserId && (
            <TurnOffTwoFactor user={user} onDone={onTwoFactorOff} />
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" disabled={loading}>
              {loading ? t("common.saving") : t("common.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </FormDialog>
  );
}

/** For somebody who lost the phone and the recovery codes. Your own is under My account. */
function TurnOffTwoFactor({ user, onDone }: { user: any; onDone: () => void }) {
  const { t } = useTranslation();
  const [asking, setAsking] = useState(false);
  const [loading, setLoading] = useState(false);
  const [off, setOff] = useState(false);

  const turnOff = async () => {
    setLoading(true);
    try {
      await api.turnOffUserTwoFactor(user.id);
      toast.success(t("two_factor.turned_off"));
      setOff(true);
      onDone();
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setLoading(false);
      setAsking(false);
    }
  };

  if (off) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border px-3 py-2">
      <span className="flex items-center gap-2 text-sm">
        <ShieldCheck className="h-4 w-4 shrink-0 text-success" />
        {t("two_factor.turned_on")}
      </span>
      <Button type="button" variant="outline" size="sm" onClick={() => setAsking(true)}>
        {t("two_factor.user_turn_off")}
      </Button>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={t("two_factor.user_off_title", { name: user.display_name || user.username })}
        description={t("two_factor.user_off_info")}
        confirmLabel={t("two_factor.turn_off")}
        variant="destructive"
        onConfirm={turnOff}
        loading={loading}
      />
    </div>
  );
}

/** A password with show and hide, and the length the server asks for. */
function PasswordField({
  label,
  hint,
  value,
  error,
  required,
  onChange,
}: {
  label: string;
  hint?: string;
  value: string;
  error?: string;
  required?: boolean;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <FormField
      label={label}
      hint={hint ?? t("auth.password_hint")}
      error={error}
      required={required}
    >
      <PasswordInput
        value={value}
        autoComplete="new-password"
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={!!error}
      />
    </FormField>
  );
}

/** The roles as cards, each saying what the role may do. */
function RolePicker({
  value,
  onChange,
  locked,
  offerOwner,
}: {
  value: string;
  onChange: (role: Role) => void;
  /** An owner's role can't be changed here. */
  locked: boolean;
  /** Whether Owner is on offer: only an owner makes someone an owner. */
  offerOwner: boolean;
}) {
  const { t } = useTranslation();
  const name = useId();
  return (
    <FormField
      label={t("users.role")}
      hint={locked ? t("users.owner_role_locked") : undefined}
      group
    >
      <div className="grid gap-1.5">
        {ROLES.filter((role) => offerOwner || role !== "Owner").map((role) => (
          <label
            key={role}
            className={cn(
              "flex cursor-pointer items-start gap-3 rounded-md border px-3 py-2 transition-colors hover:bg-accent/50",
              "has-[:checked]:border-primary has-[:checked]:bg-primary/5",
              "has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring/50",
              "has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-60 has-[:disabled]:hover:bg-transparent",
            )}
          >
            <input
              type="radio"
              name={name}
              value={role}
              checked={value === role}
              onChange={() => onChange(role)}
              disabled={locked}
              className="mt-0.5 size-4 shrink-0 accent-primary"
            />
            <span className="min-w-0">
              <span className="block text-sm font-medium leading-5">{roleName(role, t)}</span>
              <span className="block text-xs text-muted-foreground">
                {roleDescription(role, t)}
              </span>
            </span>
          </label>
        ))}
      </div>
    </FormField>
  );
}
