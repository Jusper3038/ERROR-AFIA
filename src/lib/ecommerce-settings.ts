import type { Json } from "@/integrations/supabase/types";

export type EcommerceDeliveryZone = {
  id: string;
  label: string;
  distance: string;
  distanceKm: number;
};

export type EcommerceStoreSettings = {
  sameDayDelivery: boolean;
  openingHours: string;
  heroBadge: string;
  heroDescription: string;
  heroImageUrl: string;
  freeDeliveryThreshold: number;
  deliveryBaseFee: number;
  deliveryPerKmFee: number;
  deliveryMinimumFee: number;
  deliveryZones: EcommerceDeliveryZone[];
};

export const defaultDeliveryZones: EcommerceDeliveryZone[] = [
  { id: "near", label: "Near pharmacy", distance: "0-3 km", distanceKm: 3 },
  { id: "mid", label: "Nearby estate", distance: "3-7 km", distanceKm: 7 },
  { id: "far", label: "Across town", distance: "7-12 km", distanceKm: 12 },
];

export const defaultEcommerceStoreSettings: EcommerceStoreSettings = {
  sameDayDelivery: true,
  openingHours: "Open 8am - 9pm",
  heroBadge: "Licensed pharmacy delivery",
  heroDescription:
    "Order trusted medicines, vitamins, and first-aid essentials from a pharmacy storefront connected to the clinic.",
  heroImageUrl: "https://images.unsplash.com/photo-1576091160550-2173dba999ef?auto=format&fit=crop&w=1400&q=80",
  freeDeliveryThreshold: 3000,
  deliveryBaseFee: 100,
  deliveryPerKmFee: 35,
  deliveryMinimumFee: 150,
  deliveryZones: defaultDeliveryZones,
};

const readNumber = (value: unknown, fallback: number) => {
  const nextValue = typeof value === "number" ? value : Number(value);
  return Number.isFinite(nextValue) && nextValue >= 0 ? nextValue : fallback;
};

const readString = (value: unknown, fallback: string) =>
  typeof value === "string" && value.trim() ? value.trim() : fallback;

const normalizeDeliveryZones = (value: unknown): EcommerceDeliveryZone[] => {
  if (!Array.isArray(value)) return defaultDeliveryZones;

  const zones = value
    .map((zone, index) => {
      if (!zone || typeof zone !== "object" || Array.isArray(zone)) return null;

      const record = zone as Record<string, unknown>;
      return {
        id: readString(record.id, `zone-${index + 1}`),
        label: readString(record.label, defaultDeliveryZones[index]?.label ?? `Zone ${index + 1}`),
        distance: readString(record.distance, defaultDeliveryZones[index]?.distance ?? ""),
        distanceKm: readNumber(record.distanceKm, defaultDeliveryZones[index]?.distanceKm ?? 1),
      };
    })
    .filter((zone): zone is EcommerceDeliveryZone => Boolean(zone));

  return zones.length > 0 ? zones : defaultDeliveryZones;
};

export const normalizeEcommerceStoreSettings = (settings: Json | null | undefined): EcommerceStoreSettings => {
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
    return defaultEcommerceStoreSettings;
  }

  const record = settings as Record<string, unknown>;

  return {
    sameDayDelivery:
      typeof record.sameDayDelivery === "boolean"
        ? record.sameDayDelivery
        : defaultEcommerceStoreSettings.sameDayDelivery,
    openingHours: readString(record.openingHours, defaultEcommerceStoreSettings.openingHours),
    heroBadge: readString(record.heroBadge, defaultEcommerceStoreSettings.heroBadge),
    heroDescription: readString(record.heroDescription, defaultEcommerceStoreSettings.heroDescription),
    heroImageUrl: readString(record.heroImageUrl, defaultEcommerceStoreSettings.heroImageUrl),
    freeDeliveryThreshold: readNumber(record.freeDeliveryThreshold, defaultEcommerceStoreSettings.freeDeliveryThreshold),
    deliveryBaseFee: readNumber(record.deliveryBaseFee, defaultEcommerceStoreSettings.deliveryBaseFee),
    deliveryPerKmFee: readNumber(record.deliveryPerKmFee, defaultEcommerceStoreSettings.deliveryPerKmFee),
    deliveryMinimumFee: readNumber(record.deliveryMinimumFee, defaultEcommerceStoreSettings.deliveryMinimumFee),
    deliveryZones: normalizeDeliveryZones(record.deliveryZones),
  };
};

export const ecommerceStoreSettingsToJson = (settings: EcommerceStoreSettings): Json => ({
  sameDayDelivery: settings.sameDayDelivery,
  openingHours: settings.openingHours,
  heroBadge: settings.heroBadge,
  heroDescription: settings.heroDescription,
  heroImageUrl: settings.heroImageUrl,
  freeDeliveryThreshold: settings.freeDeliveryThreshold,
  deliveryBaseFee: settings.deliveryBaseFee,
  deliveryPerKmFee: settings.deliveryPerKmFee,
  deliveryMinimumFee: settings.deliveryMinimumFee,
  deliveryZones: settings.deliveryZones.map((zone) => ({
    id: zone.id,
    label: zone.label,
    distance: zone.distance,
    distanceKm: zone.distanceKm,
  })),
});
