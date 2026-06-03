import { useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { logAudit } from "@/lib/audit";
import { exportToCSV } from "@/lib/csv-export";
import AppLayout from "@/components/AppLayout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "sonner";
import { Plus, Pencil, Trash2, Download, Search, ListPlus } from "lucide-react";
import type { Tables } from "@/integrations/supabase/types";
import { getExpiredStockCostLoss, getExpiryLabel, getSellableStockQuantity, isExpiredDrug, isExpiringSoonDrug } from "@/lib/inventory";
import { readClinicCache, withQueryTimeout, writeClinicCache } from "@/lib/clinic-cache";
import { DRUG_CATALOG, type DrugCatalogItem } from "@/lib/drug-catalog";
import { DrugAutocomplete } from "@/components/DrugAutocomplete";

const emptyDrugForm = {
  name: "",
  serial_number: "",
  expiry_date: "",
  date_of_purchase: "",
  buying_price: "",
  selling_price: "",
  stock_quantity: "",
  low_stock_threshold: "10",
};

const normalizeSearchText = (value: string) =>
  value.toLowerCase().trim().replace(/\s+/g, " ");
const INVENTORY_SUGGESTION_MIN_CHARS = 2;
const INVENTORY_SUGGESTION_DEBOUNCE_MS = 200;

const getDateSearchTokens = (value: string | null) => {
  if (!value) return [];

  const tokens = [value, value.replace(/-/g, "/")];
  const isoDateMatch = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!isoDateMatch) return tokens;

  const [, year, month, day] = isoDateMatch;
  tokens.push(
    `${day}-${month}-${year}`,
    `${month}-${day}-${year}`,
    `${day}/${month}/${year}`,
    `${month}/${day}/${year}`
  );

  return tokens;
};

type PendingSensitiveAction =
  | { type: "edit"; drug: Tables<"drugs"> }
  | { type: "delete"; drug: Tables<"drugs"> }
  | null;

const DrugsPage = () => {
  const {
    clinicOwnerId,
    hasOwnerSecurityPin,
    isSensitiveAccessVerified,
    verifySensitiveAccess,
    setOwnerSecurityPin,
  } = useAuth();
  const [drugs, setDrugs] = useState<Tables<"drugs">[]>([]);
  const [loading, setLoading] = useState(true);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingDrug, setEditingDrug] = useState<Tables<"drugs"> | null>(null);
  const [form, setForm] = useState(emptyDrugForm);
  const [pinDialogOpen, setPinDialogOpen] = useState(false);
  const [pin, setPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [verifyingPin, setVerifyingPin] = useState(false);
  const [pendingSensitiveAction, setPendingSensitiveAction] = useState<PendingSensitiveAction>(null);
  const [inventorySearch, setInventorySearch] = useState("");
  const [debouncedInventorySearch, setDebouncedInventorySearch] = useState("");
  const [catalogSearch, setCatalogSearch] = useState("");
  const [isInventorySearchFocused, setIsInventorySearchFocused] = useState(false);
  const [highlightedDrugId, setHighlightedDrugId] = useState<string | null>(null);
  const inventoryRowRefs = useRef<Record<string, HTMLTableRowElement | null>>({});
  const highlightTimeoutRef = useRef<number | null>(null);

  const fetchDrugs = async () => {
    if (!clinicOwnerId) return;
    const cached = readClinicCache<Tables<"drugs">[]>(clinicOwnerId, "drugs");
    if (cached) {
      setDrugs(cached);
      setLoading(false);
    }
    const { data } = await withQueryTimeout(
      supabase.from("drugs").select("*").eq("user_id", clinicOwnerId).order("created_at", { ascending: false }),
      { data: cached ?? [], error: null }
    );
    setDrugs(data ?? []);
    writeClinicCache(clinicOwnerId, "drugs", data ?? []);
    setLoading(false);
  };

  useEffect(() => { fetchDrugs(); }, [clinicOwnerId]);

  const resetForm = () => {
    setForm(emptyDrugForm);
    setEditingDrug(null);
  };

  const resetPinDialog = () => {
    setPin("");
    setConfirmPin("");
    setPendingSensitiveAction(null);
  };

  const openAddDialog = (catalogItem?: DrugCatalogItem) => {
    setEditingDrug(null);
    setForm({
      ...emptyDrugForm,
      name: catalogItem?.name ?? "",
    });
    setDialogOpen(true);
  };

  const openEditDialog = (drug: Tables<"drugs">) => {
    setEditingDrug(drug);
    setForm({
      name: drug.name,
      serial_number: drug.serial_number ?? "",
      expiry_date: drug.expiry_date ?? "",
      date_of_purchase: drug.date_of_purchase ?? "",
      buying_price: String(drug.buying_price),
      selling_price: String(drug.selling_price),
      stock_quantity: String(drug.stock_quantity),
      low_stock_threshold: String(drug.low_stock_threshold),
    });
    setDialogOpen(true);
  };

  const performDelete = async (drug: Tables<"drugs">) => {
    if (!confirm(`Delete "${drug.name}"?`)) return;
    const { error } = await supabase.from("drugs").delete().eq("id", drug.id);
    if (error) { toast.error(error.message); return; }
    await logAudit("Deleted drug", `Deleted ${drug.name}`);
    toast.success("Drug deleted!");
    fetchDrugs();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!clinicOwnerId) return;

    const trimmedName = form.name.trim();
    const trimmedSerial = form.serial_number.trim();
    const buyingPrice = Number(form.buying_price);
    const sellingPrice = Number(form.selling_price);
    const stockQuantity = Number(form.stock_quantity);
    const lowStockThreshold = Number(form.low_stock_threshold);

    if (!trimmedName) {
      toast.error("Drug name is required.");
      return;
    }

    if (!Number.isFinite(buyingPrice) || buyingPrice < 0) {
      toast.error("Buying price must be a valid number greater than or equal to 0.");
      return;
    }

    if (!Number.isFinite(sellingPrice) || sellingPrice < 0) {
      toast.error("Selling price must be a valid number greater than or equal to 0.");
      return;
    }

    if (sellingPrice < buyingPrice) {
      toast.error("Selling price cannot be lower than buying price.");
      return;
    }

    if (!Number.isInteger(stockQuantity) || stockQuantity < 0) {
      toast.error("Stock quantity must be a whole number greater than or equal to 0.");
      return;
    }

    if (!Number.isInteger(lowStockThreshold) || lowStockThreshold < 0) {
      toast.error("Low stock threshold must be a whole number greater than or equal to 0.");
      return;
    }

    if (form.expiry_date && form.date_of_purchase && form.date_of_purchase > form.expiry_date) {
      toast.error("Date of purchase cannot be after expiry date.");
      return;
    }

    const payload = {
      user_id: clinicOwnerId,
      name: trimmedName,
      serial_number: trimmedSerial || null,
      expiry_date: form.expiry_date || null,
      date_of_purchase: form.date_of_purchase || null,
      buying_price: buyingPrice,
      selling_price: sellingPrice,
      stock_quantity: stockQuantity,
      low_stock_threshold: lowStockThreshold,
    };

    if (editingDrug) {
      const { error } = await supabase.from("drugs").update(payload).eq("id", editingDrug.id);
      if (error) { toast.error(error.message); return; }
      await logAudit("Updated drug", `Updated ${form.name}`);
      toast.success("Drug updated!");
    } else {
      const { error } = await supabase.from("drugs").insert(payload);
      if (error) { toast.error(error.message); return; }
      await logAudit("Added drug", `Added ${form.name}`);
      toast.success("Drug added!");
    }
    setDialogOpen(false);
    resetForm();
    fetchDrugs();
  };

  const requestSensitiveAction = (action: PendingSensitiveAction) => {
    if (!action) return;

    if (isSensitiveAccessVerified()) {
      if (action.type === "edit") {
        openEditDialog(action.drug);
        return;
      }

      void performDelete(action.drug);
      return;
    }

    setPendingSensitiveAction(action);
    setPinDialogOpen(true);
  };

  const handleEdit = (drug: Tables<"drugs">) => {
    requestSensitiveAction({ type: "edit", drug });
  };

  const handleDelete = (drug: Tables<"drugs">) => {
    requestSensitiveAction({ type: "delete", drug });
  };

  useEffect(() => {
    const timeoutId = window.setTimeout(
      () => setDebouncedInventorySearch(inventorySearch),
      INVENTORY_SUGGESTION_DEBOUNCE_MS
    );
    return () => window.clearTimeout(timeoutId);
  }, [inventorySearch]);

  const normalizedInventorySearch = normalizeSearchText(debouncedInventorySearch);
  const inventorySuggestions = useMemo(() => {
    if (!normalizedInventorySearch || normalizedInventorySearch.length < INVENTORY_SUGGESTION_MIN_CHARS) return [];

    const queryTerms = normalizedInventorySearch.split(" ").filter(Boolean);

    return drugs
      .filter((drug) => {
        const searchableText = normalizeSearchText([
          drug.name,
          drug.serial_number ?? "",
          drug.expiry_date ?? "",
          drug.date_of_purchase ?? "",
          ...getDateSearchTokens(drug.expiry_date),
          ...getDateSearchTokens(drug.date_of_purchase),
        ].join(" "));

        return queryTerms.every((term) => searchableText.includes(term));
      })
      .slice(0, 8);
  }, [drugs, normalizedInventorySearch]);

  const jumpToInventoryDrug = (drug: Tables<"drugs">) => {
    setInventorySearch(drug.name);
    setIsInventorySearchFocused(false);
    setHighlightedDrugId(drug.id);

    if (highlightTimeoutRef.current) {
      window.clearTimeout(highlightTimeoutRef.current);
    }

    highlightTimeoutRef.current = window.setTimeout(() => {
      setHighlightedDrugId(null);
      highlightTimeoutRef.current = null;
    }, 2200);

    window.requestAnimationFrame(() => {
      const row = inventoryRowRefs.current[drug.id];
      row?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
  };

  const normalizedCatalogSearch = catalogSearch.trim().toLowerCase();
  const catalogMatches = useMemo(() => {
    if (!normalizedCatalogSearch) return DRUG_CATALOG.slice(0, 8);

    return DRUG_CATALOG.filter((item) => {
      const haystack = [
        item.name,
        item.category,
        ...item.commonForms,
      ].join(" ").toLowerCase();

      return haystack.includes(normalizedCatalogSearch);
    }).slice(0, 12);
  }, [normalizedCatalogSearch]);

  const handleVerifySensitiveAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingSensitiveAction) return;

    setVerifyingPin(true);
    const { error } = hasOwnerSecurityPin
      ? await verifySensitiveAccess(pin)
      : await setOwnerSecurityPin(pin);
    setVerifyingPin(false);

    if (error) {
      toast.error(error);
      return;
    }

    toast.success(hasOwnerSecurityPin ? "Owner access verified." : "Security PIN created and owner access unlocked.");

    const action = pendingSensitiveAction;
    setPinDialogOpen(false);
    resetPinDialog();

    if (action.type === "edit") {
      openEditDialog(action.drug);
      return;
    }

    await performDelete(action.drug);
  };

  const getStockBadge = (drug: Tables<"drugs">) => {
    const usableStock = getSellableStockQuantity(drug);
    if (isExpiredDrug(drug) && drug.stock_quantity > 0) return <Badge variant="destructive">DEDUCTED</Badge>;
    if (usableStock === 0) return <Badge variant="destructive">OUT OF STOCK</Badge>;
    if (usableStock <= drug.low_stock_threshold) return <Badge className="bg-yellow-500 text-yellow-950">LOW STOCK</Badge>;
    return <Badge className="bg-green-500 text-green-950">In Stock</Badge>;
  };

  const getExpiryBadge = (drug: Tables<"drugs">) => {
    if (!drug.expiry_date) return <Badge variant="outline">No Expiry</Badge>;
    if (isExpiredDrug(drug)) return <Badge variant="destructive">EXPIRED</Badge>;
    if (isExpiringSoonDrug(drug)) return <Badge className="bg-amber-500 text-amber-950">{getExpiryLabel(drug).toUpperCase()}</Badge>;
    return <Badge className="bg-sky-500 text-sky-950">VALID</Badge>;
  };

  const formatDate = (value: string | null) => value ? new Date(value).toLocaleDateString() : "-";
  const pinSetupInvalid = !hasOwnerSecurityPin && (pin.length < 4 || pin !== confirmPin);
  const sensitiveActionLabel = pendingSensitiveAction?.type === "delete" ? "delete this item" : "edit this item";

  useEffect(() => {
    return () => {
      if (highlightTimeoutRef.current) {
        window.clearTimeout(highlightTimeoutRef.current);
      }
    };
  }, []);

  return (
    <AppLayout>
      <div className="space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <h2 className="text-2xl font-bold">Inventory</h2>
          <div className="flex flex-wrap gap-2">
            <Button className="w-full sm:w-auto" variant="outline" size="sm" onClick={() => exportToCSV(drugs.map(d => ({ Name: d.name, "Serial Number": d.serial_number ?? "", "Expiry Date": d.expiry_date ?? "", "Date of Purchase": d.date_of_purchase ?? "", "Buying Price": d.buying_price, "Selling Price": d.selling_price, "Usable Stock": getSellableStockQuantity(d), "Physical Stock": d.stock_quantity, "Expired Stock Loss": getExpiredStockCostLoss(d) })), "drugs-report")}>
              <Download className="mr-2 h-4 w-4" />CSV
            </Button>
            <Dialog open={dialogOpen} onOpenChange={(o) => { setDialogOpen(o); if (!o) resetForm(); }}>
              <DialogTrigger asChild>
                <Button className="w-full sm:w-auto" size="sm" onClick={() => openAddDialog()}><Plus className="mr-2 h-4 w-4" />Add Item</Button>
              </DialogTrigger>
              <DialogContent className="max-h-[85vh] overflow-y-auto">
                <DialogHeader>
                  <DialogTitle>{editingDrug ? "Edit Drug" : "Add New Drug"}</DialogTitle>
                </DialogHeader>
                <form onSubmit={handleSubmit} className="space-y-4">
                  <div><Label>Name</Label><DrugAutocomplete value={form.name} onChange={(name) => setForm({ ...form, name })} placeholder="Search drug name..." maxLength={120} required /></div>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div><Label>Serial Number</Label><Input value={form.serial_number} onChange={(e) => setForm({ ...form, serial_number: e.target.value })} placeholder="Optional batch or serial" /></div>
                    <div><Label>Expiry Date</Label><Input type="date" value={form.expiry_date} onChange={(e) => setForm({ ...form, expiry_date: e.target.value })} /></div>
                  </div>
                  <div><Label>Date of Purchase</Label><Input type="date" value={form.date_of_purchase} onChange={(e) => setForm({ ...form, date_of_purchase: e.target.value })} /></div>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div><Label>Buying Price (KSh)</Label><Input type="number" step="0.01" min="0" value={form.buying_price} onChange={(e) => setForm({ ...form, buying_price: e.target.value })} required /></div>
                    <div><Label>Selling Price (KSh)</Label><Input type="number" step="0.01" min="0" value={form.selling_price} onChange={(e) => setForm({ ...form, selling_price: e.target.value })} required /></div>
                  </div>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div><Label>Stock Quantity</Label><Input type="number" step="1" min="0" value={form.stock_quantity} onChange={(e) => setForm({ ...form, stock_quantity: e.target.value })} required /></div>
                    <div><Label>Low Stock Threshold</Label><Input type="number" step="1" min="0" value={form.low_stock_threshold} onChange={(e) => setForm({ ...form, low_stock_threshold: e.target.value })} required /></div>
                  </div>
                  <Button type="submit" className="w-full">{editingDrug ? "Update" : "Add"} Drug</Button>
                </form>
              </DialogContent>
            </Dialog>
          </div>
        </div>

        <div className="grid gap-4 xl:grid-cols-[0.95fr_1.05fr]">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base">
                <Search className="h-4 w-4" />
                Find Inventory Item
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="relative">
                <Input
                  value={inventorySearch}
                  onFocus={() => setIsInventorySearchFocused(true)}
                  onBlur={() => window.setTimeout(() => setIsInventorySearchFocused(false), 120)}
                  onChange={(e) => setInventorySearch(e.target.value)}
                  placeholder="Search stock by drug name, batch, or date"
                />
                {isInventorySearchFocused && inventorySearch.trim() && (
                  <div className="absolute z-20 mt-2 max-h-64 w-full overflow-y-auto rounded-md border bg-background shadow-md">
                    {normalizedInventorySearch.length < INVENTORY_SUGGESTION_MIN_CHARS ? (
                      <p className="px-3 py-2 text-sm text-muted-foreground">
                        Type at least {INVENTORY_SUGGESTION_MIN_CHARS} characters to see suggestions.
                      </p>
                    ) : inventorySuggestions.length === 0 ? (
                      <p className="px-3 py-2 text-sm text-muted-foreground">No matching inventory suggestions.</p>
                    ) : (
                      inventorySuggestions.map((drug) => (
                        <button
                          key={drug.id}
                          type="button"
                          onClick={() => jumpToInventoryDrug(drug)}
                          className="block w-full border-b px-3 py-2 text-left transition last:border-b-0 hover:bg-accent/50"
                        >
                          <p className="truncate text-sm font-medium">{drug.name}</p>
                          <p className="truncate text-xs text-muted-foreground">
                            {drug.serial_number || "No serial"} | Expiry: {formatDate(drug.expiry_date)} | Stock: {drug.stock_quantity}
                          </p>
                        </button>
                      ))
                    )}
                  </div>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                Suggestions help you jump directly to an item row. The full inventory list below stays unchanged.
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base">
                <ListPlus className="h-4 w-4" />
                Drug Catalog Helper
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <Input
                value={catalogSearch}
                onChange={(e) => setCatalogSearch(e.target.value)}
                placeholder="Search a drug name to prefill a new stock item"
              />
              <div className="grid gap-2 sm:grid-cols-2">
                {catalogMatches.map((item) => (
                  <button
                    key={item.name}
                    type="button"
                    onClick={() => openAddDialog(item)}
                    className="rounded-md border bg-background p-3 text-left transition hover:border-primary/40 hover:bg-accent/40"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold">{item.name}</p>
                        <p className="mt-1 truncate text-xs text-muted-foreground">{item.category}</p>
                      </div>
                      <Plus className="h-4 w-4 shrink-0 text-primary" />
                    </div>
                    <p className="mt-2 line-clamp-1 text-xs text-muted-foreground">
                      {item.commonForms.join(", ")}
                    </p>
                  </button>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">
                Catalog picks do not become inventory until you save them with stock, purchase, and selling details.
              </p>
            </CardContent>
          </Card>
        </div>

        <Card>
          <CardContent className="overflow-x-auto p-0">
            {loading ? (
              <div className="flex items-center justify-center h-32"><div className="animate-spin rounded-full h-6 w-6 border-b-2 border-primary" /></div>
            ) : drugs.length === 0 ? (
              <div className="p-6 text-center text-muted-foreground">No drugs yet. Click "Add Drug" to get started.</div>
            ) : (
              <Table className="min-w-[920px]">
                <TableHeader>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>Serial No.</TableHead>
                    <TableHead>Expiry</TableHead>
                    <TableHead>Purchased</TableHead>
                    <TableHead>Buy Price</TableHead>
                    <TableHead>Sell Price</TableHead>
                    <TableHead>Usable Stock</TableHead>
                    <TableHead>Physical Stock</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {drugs.map((d) => (
                    <TableRow
                      key={d.id}
                      ref={(row) => {
                        inventoryRowRefs.current[d.id] = row;
                      }}
                      className={highlightedDrugId === d.id ? "bg-accent/50 transition-colors" : undefined}
                    >
                      <TableCell className="font-medium">{d.name}</TableCell>
                      <TableCell>{d.serial_number || "-"}</TableCell>
                      <TableCell>{formatDate(d.expiry_date)}</TableCell>
                      <TableCell>{formatDate(d.date_of_purchase)}</TableCell>
                      <TableCell>KSh {Number(d.buying_price).toLocaleString()}</TableCell>
                      <TableCell>KSh {Number(d.selling_price).toLocaleString()}</TableCell>
                      <TableCell>{getSellableStockQuantity(d)}</TableCell>
                      <TableCell>{d.stock_quantity}</TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-2">
                          {getStockBadge(d)}
                          {getExpiryBadge(d)}
                        </div>
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex justify-end gap-1">
                          <Button variant="ghost" size="icon" onClick={() => handleEdit(d)}><Pencil className="h-4 w-4" /></Button>
                          <Button variant="ghost" size="icon" onClick={() => handleDelete(d)}><Trash2 className="h-4 w-4" /></Button>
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
      <Dialog
        open={pinDialogOpen}
        onOpenChange={(open) => {
          setPinDialogOpen(open);
          if (!open) {
            resetPinDialog();
          }
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{hasOwnerSecurityPin ? "Enter Owner Security PIN" : "Create Owner Security PIN"}</DialogTitle>
            <DialogDescription>
              {hasOwnerSecurityPin
                ? `Enter the owner Security PIN to ${sensitiveActionLabel}.`
                : `Create a 4 to 6 digit owner Security PIN before you can ${sensitiveActionLabel}. Adding new inventory remains open.`}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleVerifySensitiveAction} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="inventory-owner-pin">Owner Security PIN</Label>
              <PasswordInput
                id="inventory-owner-pin"
                inputMode="numeric"
                maxLength={6}
                value={pin}
                onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 6))}
                placeholder="Enter 4 to 6 digits"
                required
              />
            </div>
            {!hasOwnerSecurityPin && (
              <div className="space-y-2">
                <Label htmlFor="inventory-owner-pin-confirm">Confirm Security PIN</Label>
                <PasswordInput
                  id="inventory-owner-pin-confirm"
                  inputMode="numeric"
                  maxLength={6}
                  value={confirmPin}
                  onChange={(e) => setConfirmPin(e.target.value.replace(/\D/g, "").slice(0, 6))}
                  placeholder="Re-enter Security PIN"
                  required
                />
              </div>
            )}
            <DialogFooter>
              <Button type="submit" disabled={verifyingPin || pinSetupInvalid}>
                {verifyingPin ? "Verifying..." : hasOwnerSecurityPin ? "Unlock Action" : "Save PIN"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </AppLayout>
  );
};

export default DrugsPage;
