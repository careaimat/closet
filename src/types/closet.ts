export type Category =
  | 'Outerwear'
  | 'Tops'
  | 'Bottoms'
  | 'Shoes'
  | 'Accessories';

export type TabId = 'Everything' | Category;

export type WorkspaceView = 'archive' | 'today' | 'outfits' | 'style' | 'history' | 'acquisitions';

export type Season = 'Spring' | 'Summer' | 'Autumn' | 'Winter' | 'All-Season';

export type Occasion = 'Everyday' | 'Work' | 'Dinner' | 'Travel' | 'Formal';

export type Condition = 'New' | 'Excellent' | 'Good' | 'Worn';

export type SortMode = 'luminance' | 'recent' | 'worn';

export type ViewLayout = 'continuous' | 'sectioned';

export type AcquisitionStatus = 'suggested' | 'saved' | 'dismissed' | 'bought';

export type SyncStatus = 'local' | 'syncing' | 'synced' | 'offline' | 'error';

export interface WearLogEntry {
  id: string;
  itemId: string;
  outfitId?: string;
  wornAt: string;
  wornOn?: string; // local calendar date YYYY-MM-DD
  note?: string;
}

export interface CanvasItemPlacement {
  garmentId: string;
  x: number; // normalized % (0..100)
  y: number; // normalized % (0..100)
  scale: number; // 0.4..1.8
  zIndex: number;
}

export interface Outfit {
  id: string;
  name: string;
  notes: string;
  itemIds: string[];
  canvas: CanvasItemPlacement[];
  wearCount: number;
  lastWorn: string | null;
  isDemo?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface WeatherSnapshot {
  summary: string;
  tempC?: number | null;
  feelsLikeLowC?: number | null;
  feelsLikeHighC?: number | null;
  precipChance?: number | null;
  city?: string;
  condition?: string;
  source: 'manual' | 'open-meteo';
}

export interface StyleOutfitSuggestion {
  title: string;
  itemIds: string[];
  reason: string;
}

export interface StyleRequest {
  id: string;
  prompt: string;
  weather: WeatherSnapshot | null;
  status: 'pending' | 'done' | 'error';
  outfits: StyleOutfitSuggestion[];
  error?: string;
  createdAt: string;
  answeredAt: string | null;
}

export interface Garment {
  id: string;
  slug: string;
  name: string;
  description: string;
  category: Category;
  subcategory: string;
  brand: string;
  size: string;
  color: string;
  material: string;
  condition: Condition;
  seasons: Season[];
  occasions: Occasion[];
  notes: string;
  thumbUrl: string;
  fullUrl: string;
  thumbFileId?: string;
  fullFileId?: string;
  originalFileId?: string;
  dominantHex: string;
  dominantLuminance: number;
  manualOrder?: number;
  pinned?: boolean;
  initialWears?: number;
  acquiredOn?: string | null;
  deletedAt?: string | null;
  wearCount: number;
  lastWorn: string | null;
  archived: boolean;
  isDemo: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AcquisitionItem {
  id: string;
  gapReason: string;
  name: string;
  category: Category;
  subcategory: string;
  brand: string;
  shopName: string;
  productUrl: string;
  imageUrl: string;
  price: number | null;
  originalPrice: number | null;
  currency: string;
  discountNote: string;
  status: AcquisitionStatus;
  checkedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface WardrobePreferences {
  city: string;
  currency: string;
  sizesByCategory: Partial<Record<Category, string>>;
  preferredShops: string[];
  budgetNotes: string;
}

export interface CloudConfig {
  apiUrl: string;
  sessionToken?: string;
  expiresAt?: string;
  authMode: 'telegram' | 'passphrase';
  styleMode?: 'auto' | 'queue';
  connectedAt: string;
}

export type PendingOperation =
  | {
      id: string;
      type: 'wear.log';
      payload: {
        logId: string;
        itemId: string;
        wornAt: string;
        wornOn?: string;
        note?: string;
      };
      createdAt: string;
    }
  | {
      id: string;
      type: 'wear.undo';
      payload: {
        logId: string;
        itemId: string;
        previousWearCount: number;
        previousLastWorn: string | null;
      };
      createdAt: string;
    }
  | {
      id: string;
      type: 'item.update';
      payload: {
        itemId: string;
        patch: Partial<Omit<Garment, 'id' | 'slug' | 'createdAt' | 'thumbUrl' | 'fullUrl'>>;
      };
      createdAt: string;
    }
  | {
      id: string;
      type: 'item.reorder';
      payload: {
        orders: { id: string; manualOrder: number | null }[];
      };
      createdAt: string;
    }
  | {
      id: string;
      type: 'item.delete';
      payload: {
        itemId: string;
      };
      createdAt: string;
    }
  | {
      id: string;
      type: 'outfit.upsert';
      payload: {
        outfit: Outfit;
      };
      createdAt: string;
    }
  | {
      id: string;
      type: 'outfit.delete';
      payload: {
        outfitId: string;
      };
      createdAt: string;
    }
  | {
      id: string;
      type: 'outfit.wear';
      payload: {
        outfitId: string;
        wornAt: string;
        wornOn?: string;
        entries: { logId: string; itemId: string }[];
      };
      createdAt: string;
    }
  | {
      id: string;
      type: 'outfit.wearUndo';
      payload: {
        outfitId: string;
        previousOutfitWearCount: number;
        previousOutfitLastWorn: string | null;
        entries: {
          logId: string;
          itemId: string;
          previousWearCount: number;
          previousLastWorn: string | null;
        }[];
      };
      createdAt: string;
    };

export interface ClosetFilters {
  tab: TabId;
  query: string;
  color: string;
  brand: string;
  season: Season | '';
  occasion: Occasion | '';
  unwornSixMonths: boolean;
  showArchived: boolean;
}

export interface ClosetState {
  garments: Garment[];
  outfits: Outfit[];
  wearLogs: WearLogEntry[];
  styleRequests: StyleRequest[];
  outfitTrayIds: string[];
  lastSyncedAt: string;
  demoWiped: boolean;
}

export interface ToastAction {
  id: string;
  message: string;
  undoLabel?: string;
  onUndo?: () => void;
}

export const TABS: TabId[] = [
  'Everything',
  'Outerwear',
  'Tops',
  'Bottoms',
  'Shoes',
  'Accessories',
];

export const CATEGORIES: Category[] = [
  'Outerwear',
  'Tops',
  'Bottoms',
  'Shoes',
  'Accessories',
];

export const SEASONS: Season[] = [
  'Spring',
  'Summer',
  'Autumn',
  'Winter',
  'All-Season',
];

export const OCCASIONS: Occasion[] = [
  'Everyday',
  'Work',
  'Dinner',
  'Travel',
  'Formal',
];

export const CONDITIONS: Condition[] = ['New', 'Excellent', 'Good', 'Worn'];

export const SUBCATEGORY_ORDER: Record<Category, string[]> = {
  Outerwear: ['Coats', 'Jackets', 'Blazers', 'Vests'],
  Tops: ['T-Shirts', 'Long Sleeves', 'Shirts', 'Knitwear'],
  Bottoms: ['Trousers', 'Denim', 'Shorts', 'Skirts'],
  Shoes: ['Sneakers', 'Loafers', 'Boots', 'Sandals'],
  Accessories: ['Bags', 'Scarves', 'Belts', 'Hats', 'Eyewear'],
};
