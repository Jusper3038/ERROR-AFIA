import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { logAudit } from "@/lib/audit";
import { useAuth } from "@/contexts/AuthContext";
import AppLayout from "@/components/AppLayout";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "sonner";
import { Inbox, Mail, Power, Rocket, ShieldCheck, Trash2, Users as UsersIcon } from "lucide-react";
import type { Enums, Tables } from "@/integrations/supabase/types";
import { readClinicCache, withQueryTimeout, writeClinicCache } from "@/lib/clinic-cache";
import { ALL_RELEASED_APPS, RELEASED_APP_OPTIONS, type ReleasedAppKey } from "@/lib/app-releases";

type SystemUser = {
  clinic_name: string;
  created_at: string;
  deactivated_at: string | null;
  email: string;
  is_active: boolean;
  name: string;
  profile_id: string;
  role: Enums<"app_role">;
  updated_at: string;
  user_id: string;
};

type LeadRow = Tables<"leads">;

const UsersPage = () => {
  const { isPlatformOwner, claimPlatformOwnerAccess, loading, user, releasedApps, refreshReleasedApps } = useAuth();
  const [users, setUsers] = useState<SystemUser[]>([]);
  const [leads, setLeads] = useState<LeadRow[]>([]);
  const [draftReleasedApps, setDraftReleasedApps] = useState<ReleasedAppKey[]>(releasedApps);
  const [searchTerm, setSearchTerm] = useState("");
  const [loadingUsers, setLoadingUsers] = useState(false);
  const [loadingLeads, setLoadingLeads] = useState(false);
  const [savingReleases, setSavingReleases] = useState(false);
  const [savingCommissions, setSavingCommissions] = useState(false);
  const [commissionForm, setCommissionForm] = useState({
    sales_commission_rate: "3",
    delivery_commission_rate: "10",
  });
  const [claimingAccess, setClaimingAccess] = useState(false);
  const [deletingUserId, setDeletingUserId] = useState<string | null>(null);
  const [updatingStatusUserId, setUpdatingStatusUserId] = useState<string | null>(null);

  const fetchUsers = async () => {
    const cached = readClinicCache<SystemUser[]>(user?.id ?? null, "platform_users");
    if (cached) {
      setUsers(cached);
      setLoadingUsers(false);
    }

    if (!cached) setLoadingUsers(true);
    const { data, error } = await withQueryTimeout(
      supabase.rpc("get_platform_accounts"),
      { data: cached ?? [], error: null }
    );
    setLoadingUsers(false);

    if (error) {
      toast.error(error.message);
      return;
    }

    const nextUsers = (data ?? []) as SystemUser[];
    setUsers(nextUsers);
    writeClinicCache(user?.id ?? null, "platform_users", nextUsers);
  };

  const fetchLeads = async () => {
    const cached = readClinicCache<LeadRow[]>(user?.id ?? null, "platform_leads");
    if (cached) {
      setLeads(cached);
      setLoadingLeads(false);
    }

    if (!cached) setLoadingLeads(true);
    const { data, error } = await withQueryTimeout(
      supabase
        .from("leads")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(8),
      { data: cached ?? [], error: null }
    );
    setLoadingLeads(false);

    if (error) {
      toast.error(error.message);
      return;
    }

    const nextLeads = (data ?? []) as LeadRow[];
    setLeads(nextLeads);
    writeClinicCache(user?.id ?? null, "platform_leads", nextLeads);
  };

  const fetchCommissionSettings = async () => {
    const { data, error } = await supabase
      .from("platform_ecommerce_settings")
      .select("*")
      .eq("id", true)
      .maybeSingle();

    if (error) {
      toast.error(error.message);
      return;
    }

    if (data) {
      setCommissionForm({
        sales_commission_rate: String(data.sales_commission_rate),
        delivery_commission_rate: String(data.delivery_commission_rate),
      });
    }
  };

  useEffect(() => {
    setDraftReleasedApps(releasedApps);
  }, [releasedApps]);

  useEffect(() => {
    if (!isPlatformOwner) {
      setUsers([]);
      setLeads([]);
      return;
    }

    void fetchUsers();
    void fetchLeads();
    void fetchCommissionSettings();
  }, [isPlatformOwner]);

  const handleToggleReleasedApp = (app: ReleasedAppKey) => {
    setDraftReleasedApps((current) =>
      current.includes(app)
        ? current.filter((item) => item !== app)
        : [...current, app]
    );
  };

  const handleSaveReleases = async () => {
    setSavingReleases(true);
    const rows = ALL_RELEASED_APPS.map((app) => ({
      app_key: app,
      is_enabled: draftReleasedApps.includes(app),
      updated_by: user?.id ?? null,
      updated_at: new Date().toISOString(),
    }));

    const { error } = await (supabase as any)
      .from("platform_app_releases")
      .upsert(rows, { onConflict: "app_key" });
    setSavingReleases(false);

    if (error) {
      toast.error(error.message);
      return;
    }

    await logAudit("Updated live applications", `Live apps: ${draftReleasedApps.join(", ") || "none"}`);
    await refreshReleasedApps();
    toast.success("Live application settings saved.");
  };

  const handleSaveCommissions = async () => {
    const salesCommission = Number(commissionForm.sales_commission_rate);
    const deliveryCommission = Number(commissionForm.delivery_commission_rate);

    if (
      !Number.isFinite(salesCommission) ||
      !Number.isFinite(deliveryCommission) ||
      salesCommission < 0 ||
      deliveryCommission < 0 ||
      salesCommission > 100 ||
      deliveryCommission > 100
    ) {
      toast.error("Commission rates must be between 0 and 100.");
      return;
    }

    setSavingCommissions(true);
    const { error } = await supabase
      .from("platform_ecommerce_settings")
      .update({
        sales_commission_rate: salesCommission,
        delivery_commission_rate: deliveryCommission,
        updated_at: new Date().toISOString(),
      })
      .eq("id", true);
    setSavingCommissions(false);

    if (error) {
      toast.error(error.message);
      return;
    }

    await logAudit("Updated ecommerce commission settings", `Sales ${salesCommission}%, delivery ${deliveryCommission}%.`);
    toast.success("Ecommerce commission settings saved.");
  };

  const handleDelete = async (account: SystemUser) => {
    const confirmed = window.confirm(
      `Delete ${account.name || account.email}? This removes the account and all records linked to it.`
    );

    if (!confirmed) return;

    setDeletingUserId(account.user_id);
    const { error } = await supabase.rpc("platform_delete_account", {
      p_user_id: account.user_id,
    });
    setDeletingUserId(null);

    if (error) {
      toast.error(error.message);
      return;
    }

    await logAudit("Deleted platform account", `Deleted ${account.email}`);
    toast.success("User account deleted.");
    void fetchUsers();
  };

  const handleToggleStatus = async (account: SystemUser) => {
    const nextActiveState = !account.is_active;
    const actionLabel = nextActiveState ? "reactivate" : "deactivate";
    const confirmed = window.confirm(
      `${actionLabel.charAt(0).toUpperCase()}${actionLabel.slice(1)} ${account.name || account.email}?`
    );

    if (!confirmed) return;

    setUpdatingStatusUserId(account.user_id);
    const { error } = await supabase.rpc("platform_set_account_status", {
      p_user_id: account.user_id,
      p_is_active: nextActiveState,
      p_reason: nextActiveState ? null : "Deactivated by platform owner",
    });
    setUpdatingStatusUserId(null);

    if (error) {
      toast.error(error.message);
      return;
    }

    await logAudit(
      nextActiveState ? "Reactivated platform account" : "Deactivated platform account",
      `${nextActiveState ? "Reactivated" : "Deactivated"} ${account.email}`
    );
    toast.success(`Account ${nextActiveState ? "reactivated" : "deactivated"}.`);
    void fetchUsers();
  };

  const filteredUsers = users.filter((account) => {
    const needle = searchTerm.trim().toLowerCase();
    if (!needle) return true;

    return [account.name, account.email, account.clinic_name, account.role].some((value) =>
      value?.toLowerCase().includes(needle)
    );
  });

  if (loading) {
    return (
      <AppLayout>
        <div className="flex min-h-[50vh] items-center justify-center">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-primary/25 border-t-primary" />
        </div>
      </AppLayout>
    );
  }

  if (!isPlatformOwner) {
    return (
      <AppLayout>
        <div className="space-y-6">
          <div>
            <h2 className="text-2xl font-bold">Platform Accounts</h2>
            <p className="text-sm text-muted-foreground">
              This page is reserved for the first account that claimed creator access.
            </p>
          </div>

          <Card className="border-primary/20">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <ShieldCheck className="h-5 w-5" />
                Creator Access
              </CardTitle>
              <CardDescription>
                Current account: {user?.email || "Unknown user"}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <p className="text-sm text-muted-foreground">
                Claim creator access from Settings on the first account, then this page will appear only for that account.
              </p>
              <Button type="button" onClick={() => void claimPlatformOwnerAccess()} disabled={claimingAccess}>
                {claimingAccess ? "Opening..." : "Retry Creator Access"}
              </Button>
            </CardContent>
          </Card>
        </div>
      </AppLayout>
    );
  }

  return (
    <AppLayout>
      <div className="space-y-6">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <h2 className="text-2xl font-bold">Platform Accounts</h2>
            <p className="text-sm text-muted-foreground">
              Creator-only view of every clinic account using this system.
            </p>
          </div>
          <Input
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Search by name, email, clinic, or role"
            className="w-full lg:w-[320px]"
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm font-medium">Total Users</CardTitle>
            </CardHeader>
            <CardContent className="flex items-center justify-between">
              <span className="text-2xl font-bold">{users.length}</span>
              <UsersIcon className="h-5 w-5 text-muted-foreground" />
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm font-medium">Active Accounts</CardTitle>
            </CardHeader>
            <CardContent>
              <span className="text-2xl font-bold">{users.filter((account) => account.is_active).length}</span>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm font-medium">Deactivated</CardTitle>
            </CardHeader>
            <CardContent>
              <span className="text-2xl font-bold">{users.filter((account) => !account.is_active).length}</span>
            </CardContent>
          </Card>
        </div>

        <Card className="border-primary/20">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Rocket className="h-5 w-5" />
              Live Applications
            </CardTitle>
            <CardDescription>
              Choose which finished modules are visible and accessible to app users. Platform Accounts stays creator-only.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {RELEASED_APP_OPTIONS.map((option) => {
                const enabled = draftReleasedApps.includes(option.key);
                return (
                  <button
                    key={option.key}
                    type="button"
                    onClick={() => handleToggleReleasedApp(option.key)}
                    className={`rounded-lg border p-4 text-left transition ${
                      enabled
                        ? "border-primary bg-primary/5 shadow-sm"
                        : "border-border bg-muted/30 opacity-75"
                    }`}
                  >
                    <div className="flex items-start gap-3">
                      <div className={`rounded-md p-2 ${enabled ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"}`}>
                        <option.icon className="h-5 w-5" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <p className="font-semibold">{option.label}</p>
                          <Badge variant={enabled ? "default" : "secondary"}>
                            {enabled ? "Live" : "Hidden"}
                          </Badge>
                        </div>
                        <p className="mt-1 text-sm text-muted-foreground">{option.description}</p>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
            <div className="flex flex-col gap-2 border-t pt-4 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-sm text-muted-foreground">
                Hidden modules disappear from Home, the sidebar, and protected routes.
              </p>
              <Button type="button" onClick={handleSaveReleases} disabled={savingReleases}>
                {savingReleases ? "Saving..." : "Save Live Apps"}
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card className="border-primary/20">
          <CardHeader>
            <CardTitle>Marketplace Commission</CardTitle>
            <CardDescription>
              Creator-controlled cuts applied to ecommerce orders. Pharmacies can edit delivery zones, but not these rates.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-3 md:grid-cols-2">
              <div className="space-y-2">
                <label htmlFor="platform-sales-commission" className="text-sm font-medium">
                  Online sales commission (%)
                </label>
                <Input
                  id="platform-sales-commission"
                  type="number"
                  min="0"
                  max="100"
                  value={commissionForm.sales_commission_rate}
                  onChange={(event) => setCommissionForm({ ...commissionForm, sales_commission_rate: event.target.value })}
                />
              </div>
              <div className="space-y-2">
                <label htmlFor="platform-delivery-commission" className="text-sm font-medium">
                  Delivery commission (%)
                </label>
                <Input
                  id="platform-delivery-commission"
                  type="number"
                  min="0"
                  max="100"
                  value={commissionForm.delivery_commission_rate}
                  onChange={(event) => setCommissionForm({ ...commissionForm, delivery_commission_rate: event.target.value })}
                />
              </div>
            </div>
            <div className="flex flex-col gap-2 border-t pt-4 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-sm text-muted-foreground">
                Example on KSh 2,000 products and KSh 250 delivery: platform earns KSh{" "}
                {Math.round((2000 * Number(commissionForm.sales_commission_rate || 0)) / 100 + (250 * Number(commissionForm.delivery_commission_rate || 0)) / 100).toLocaleString()};
                rider payout is KSh {Math.round(250 - (250 * Number(commissionForm.delivery_commission_rate || 0)) / 100).toLocaleString()}.
              </p>
              <Button type="button" onClick={handleSaveCommissions} disabled={savingCommissions}>
                {savingCommissions ? "Saving..." : "Save Commission"}
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card className="border-primary/20">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Inbox className="h-5 w-5" />
              Lead Inbox
            </CardTitle>
            <CardDescription>
              Homepage leads are visible here only for the creator of the system, not for clinic owners.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {loadingLeads ? (
              <div className="text-sm text-muted-foreground">Loading leads...</div>
            ) : leads.length === 0 ? (
              <div className="rounded-xl border bg-muted/40 p-4 text-sm text-muted-foreground">
                No leads yet. Once someone submits the popup on the homepage, their details will appear here.
              </div>
            ) : (
              <div className="space-y-3">
                {leads.map((lead) => (
                  <div key={lead.id} className="rounded-2xl border bg-background p-4 shadow-sm">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="font-semibold text-foreground">{lead.full_name}</p>
                          <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">
                            {lead.status}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
                          <span className="inline-flex items-center gap-1">
                            <Mail className="h-4 w-4" />
                            {lead.email}
                          </span>
                          <span>{lead.clinic_name}</span>
                        </div>
                      </div>
                      <div className="text-sm text-muted-foreground">
                        {new Date(lead.created_at).toLocaleString([], {
                          dateStyle: "medium",
                          timeStyle: "short",
                        })}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>User Directory</CardTitle>
          </CardHeader>
          <CardContent className="overflow-x-auto p-0">
            {loadingUsers ? (
              <div className="flex h-32 items-center justify-center">
                <div className="h-6 w-6 animate-spin rounded-full border-b-2 border-primary" />
              </div>
            ) : filteredUsers.length === 0 ? (
              <div className="p-6 text-center text-muted-foreground">No users found for this search.</div>
            ) : (
              <Table className="min-w-[980px]">
                <TableHeader>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>Email</TableHead>
                    <TableHead>Clinic</TableHead>
                    <TableHead>Role</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Joined</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredUsers.map((account) => (
                    <TableRow key={account.user_id}>
                      <TableCell className="font-medium">{account.name || "-"}</TableCell>
                      <TableCell>{account.email || "-"}</TableCell>
                      <TableCell>{account.clinic_name || "-"}</TableCell>
                      <TableCell>
                        <Badge variant={account.role === "admin" ? "default" : "secondary"}>{account.role}</Badge>
                      </TableCell>
                      <TableCell>
                        <Badge variant={account.is_active ? "default" : "destructive"}>
                          {account.is_active ? "Active" : "Deactivated"}
                        </Badge>
                      </TableCell>
                      <TableCell>{new Date(account.created_at).toLocaleDateString()}</TableCell>
                      <TableCell className="text-right">
                        <div className="flex flex-wrap justify-end gap-2">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => handleToggleStatus(account)}
                            disabled={updatingStatusUserId === account.user_id}
                          >
                            <Power className="mr-2 h-4 w-4" />
                            {updatingStatusUserId === account.user_id
                              ? "Saving..."
                              : account.is_active ? "Deactivate" : "Reactivate"}
                          </Button>
                          <Button
                            type="button"
                            variant="destructive"
                            size="sm"
                            onClick={() => handleDelete(account)}
                            disabled={deletingUserId === account.user_id}
                          >
                            <Trash2 className="mr-2 h-4 w-4" />
                            {deletingUserId === account.user_id ? "Deleting..." : "Delete"}
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </div>
    </AppLayout>
  );
};

export default UsersPage;
