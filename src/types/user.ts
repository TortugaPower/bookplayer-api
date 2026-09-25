export interface SignApple {
  token_id: string;
  client_id?: string;
}

export interface VerificationSuccess {
  success: true;
  user: {
    userId: string;
    email?: string;
    name?: string;
    picture?: string;
  };
}

export interface VerificationFailure {
  success: false;
  error: string;
}

export type VerificationResult = VerificationSuccess | VerificationFailure;

export type User = {
  id_user?: number;
  email: string;
  password?: string;
  active?: boolean;
  created_at?: string;
  updated_at?: string;
  session?: string;
  external_id?: string;
  subscriptions?: SubscriptionTier[]
};

export type SubscriptionUser = {
  id_user?: number;
  email: string;
  external_id: string;
};

export type UserSession = {
  email?: string;
  session?: string;
  user_id?: number;
};

export type UserDevice = {
  id_user_device?: number;
  user_id: number;
  external_id: string;
  device_os: string;
  active: boolean;
  created_at?: string;
  updated_at?: string;
};

export enum SubscriptionTierEnum {
  FREE = 'free',
  PLUS = 'plus',
  LITE = 'lite',
  PRO = 'pro',
}

export type SubscriptionTier = SubscriptionTierEnum.FREE 
  | SubscriptionTierEnum.PLUS 
  | SubscriptionTierEnum.LITE 
  | SubscriptionTierEnum.PRO;

export type SubscriptionState = {
  active: boolean;
  verified: 'rc' | 'local';
  subscriptions: string[];
};

export type AppleJWT = {
  iss: string;
  aud: string;
  exp: number;
  iat: number;
  sub: string;
  email: string;
  auth_time?: number;
  email_verified?: boolean;
  is_private_email?: boolean;
  real_user_status?: number;
};

export type RevenuecatEvent = {
  aliasis: string[];
  app_id: string;
  country_code: string;
  currency: string;
  // RC sends both, but in our stored webhook payloads `entitlement_ids` is the
  // populated field (~98% of events, full history) while `entitlement_id` is
  // almost always null. SubscriptionService reads the plural array; the
  // singular is kept only to mirror the wire shape.
  entitlement_id: string;
  entitlement_ids?: string[];
  environment: string;
  event_timestamp_ms: number;
  expiration_at_ms: number;
  id: string;
  original_app_user_id: string;
  period_type: string;
  price: number;
  product_id: string;
  purchased_at_ms: number;
  takehome_percentage: number;
  type: string;
  // JSON null on Web Billing's INVOICE_ISSUANCE events; missing on TRANSFER,
  // which names no subscriber (only transferred_from / transferred_to).
  aliases?: string[] | null;
};

// Every webhook event type RevenueCat documents
// (https://www.revenuecat.com/docs/integrations/webhooks/event-types-and-fields).
// No RevenueCat SDK exports them, so they are mirrored here.
// `RevenuecatEvent.type` stays a string: a webhook can carry a type newer
// than this list.
export enum SubscriptionEventType {
  TEST = 'TEST',
  INITIAL_PURCHASE = 'INITIAL_PURCHASE',
  RENEWAL = 'RENEWAL',
  CANCELLATION = 'CANCELLATION',
  UNCANCELLATION = 'UNCANCELLATION',
  NON_RENEWING_PURCHASE = 'NON_RENEWING_PURCHASE',
  SUBSCRIPTION_PAUSED = 'SUBSCRIPTION_PAUSED',
  EXPIRATION = 'EXPIRATION',
  BILLING_ISSUE = 'BILLING_ISSUE',
  PRODUCT_CHANGE = 'PRODUCT_CHANGE',
  SUBSCRIPTION_EXTENDED = 'SUBSCRIPTION_EXTENDED',
  REFUND_REVERSED = 'REFUND_REVERSED',
  INVOICE_ISSUANCE = 'INVOICE_ISSUANCE',
  TRANSFER = 'TRANSFER',
  TEMPORARY_ENTITLEMENT_GRANT = 'TEMPORARY_ENTITLEMENT_GRANT',
  VIRTUAL_CURRENCY_TRANSACTION = 'VIRTUAL_CURRENCY_TRANSACTION',
  EXPERIMENT_ENROLLMENT = 'EXPERIMENT_ENROLLMENT',
  PURCHASE_REDEEMED = 'PURCHASE_REDEEMED',
  // Deprecated: newer RevenueCat projects don't receive it.
  SUBSCRIBER_ALIAS = 'SUBSCRIBER_ALIAS',
  PRICE_INCREASE_CONSENT_REQUIRED = 'PRICE_INCREASE_CONSENT_REQUIRED',
  PRICE_INCREASE_CONSENT_APPROVED = 'PRICE_INCREASE_CONSENT_APPROVED',
}

export type HTTPMethod =
  | 'get'
  | 'GET'
  | 'delete'
  | 'DELETE'
  | 'head'
  | 'HEAD'
  | 'options'
  | 'OPTIONS'
  | 'post'
  | 'POST'
  | 'put'
  | 'PUT'
  | 'patch'
  | 'PATCH'
  | 'purge'
  | 'PURGE'
  | 'link'
  | 'LINK'
  | 'unlink'
  | 'UNLINK';

export interface RestClientProps {
  headers?: object;
  baseURL: string;
  body?: object | null;
  service: string;
  method: HTTPMethod;
  timeout?: number;
}

export enum LibraryItemOutput {
  DB = '1',
  API = '0',
}
export enum LibraryItemType {
  BOOK = '2',
  FOLDER = '0',
  BOUND = '1',
}
export interface LibraryItem {
  relativePath: string;
  originalFileName: string;
  title: string;
  details: string;
  speed: number;
  currentTime: number;
  duration: number;
  percentCompleted: number;
  isFinished: boolean;
  orderRank: number;
  lastPlayDateTimestamp: number;
  type: LibraryItemType;
  url: string | null | undefined;
  expires_in?: number;
  thumbnail?: string;
  synced?: boolean;
  source_path?: string;
  uuid?: string;
  externalResources?: ExternalResource[] | null | undefined;
  /**
   * Only on the one item a client is about to play or download: whether its
   * bytes are readable now, or being thawed out of Deep Archive (~12 h). Absent
   * on listings and when the object could not be checked.
   */
  storageState?: StorageState;
}

export type StorageState = 'available' | 'restoring';

// Providers that are servers a book's file comes from. The other kind — a
// metadata service like Hardcover — links a book but never has a file, and its
// sync_status is the client's own marker, never a file state for us to set.
export const MEDIA_SERVER_PROVIDERS = ['jellyfin', 'audiobookshelf'];

// Wire/API contract (camelCase) — what the iOS client sends and receives.
export interface ExternalResource {
  providerName: string;
  providerId: string;
  syncStatus: string;
  lastSyncedAt: Date | null;
  processedFile: boolean;
  hostId?: string | null;
}

// Database row — snake_case columns per CLAUDE.md. Mapped to/from
// ExternalResource at the LibraryDB boundary.
export interface ExternalResourceDb {
  id: number;
  library_item_id: number;
  provider_name: string;
  provider_id: string;
  sync_status: string;
  last_synced_at: Date | null;
  processed_file: boolean;
  host_id: string | null;
  active: boolean;
  created_at: Date;
  updated_at: Date;
}

export interface LibraryItemMovedDB {
  id_library_item: number;
  key: string;
  old_key: string;
  type: LibraryItemType;
  original_filename: string;
  source_path?: string;
}

export interface LibraryItemDB {
  id_library_item?: number;
  user_id?: number;
  key: string;
  original_filename: string;
  title: string;
  speed: number;
  actual_time: string;
  details: string;
  duration: string;
  percent_completed: number;
  order_rank: number;
  last_play_date: number;
  type: LibraryItemType;
  is_finish: boolean;
  thumbnail?: string;
  active?: boolean;
  synced: boolean;
  source_path?: string;
  uuid?: string;
}

export interface StorageItem {
  Key?: string;
  LastModified?: Date;
  ETag?: string;
  Size?: number;
  isFolder?: boolean;
}

export enum StorageAction {
  PUT = 'put',
  GET = 'get',
}

export enum StorageOrigin {
  S3 = 'S3',
}

export interface Bookmark {
  title?: string;
  key: string;
  uuid?: string;
  note?: string;
  time: number;
  library_item_id?: number;
  active: boolean;
}

export interface UserStats {
  user_id: number;
  email: string;
  status: string;
  books: number;
  folders: number;
  bounds: number;
  size: number;
}

export interface UserBooks {
  user_id: number;
  email: string;
  key: string;
  id_library_item: number;
  synced: boolean;
  source_path?: string;
}
export enum S3ValidHeader {
  'range' = 'Range',
  'if-match' = 'IfMatch',
  'if-modified-since' = 'IfModifiedSince',
  'if-none-match' = 'IfNoneMatch',
  'if-unmodified-since' = 'IfUnmodifiedSince',
}
export type S3ClientHeaders = {
  [key in S3ValidHeader]?: string | Date;
};

export type EmailObjAttachment = {
  filename: string;
  path?: string;
  contentType?: string;
  content?: Buffer;
};

export type EmailObj = {
  to: string;
  cc?: string;
  bcc?: string;
  subject: string;
  html: string;
  attachments?: Array<EmailObjAttachment>;
};

export enum UserEventEnum {
  SECOND_ONBOARDING_START = 'second_onboarding_start',
  SECOND_ONBOARDING_SKIP = 'second_onboarding_skip',
  SECOND_ONBOARDING_SUBSCRIPTION = 'second_onboarding_subscription',
  SECOND_ONBOARDING_TIP = 'second_onboarding_tip',
}
export interface UserEvent {
  id_user_event?: number;
  user_id?: number;
  external_id?: string;
  event_name: UserEventEnum;
  event_data: object;
  created_at: string;
}

export interface ItemMatchPayload {
  key: string;
  uuid: string;
}

export interface MatchUuidsResult {
  applied: string[];
  conflicts: ItemMatchPayload[];
}

/**
 * `PUT /`'s answer. `conflicts` lists, in the `POST /uuids` shape, an upload
 * that merged into the item already at its key (docs/same-name-merges.md):
 * `key` is the uuid the app sent, `uuid` the one the item keeps.
 */
export interface PutObjectResult {
  content: LibraryItem | null;
  conflicts: ItemMatchPayload[];
}

/**
 * One same-kind clash a key rewrite resolved by merging the arriving row into
 * the row already at its key (docs/same-name-merges.md).
 */
export interface KeyRewriteMerge {
  fromId: number;
  /** The merged-away row's uuid: now a pointer, or the uuid the survivor took when it had none */
  fromUuid: string | null;
  intoId: number;
  intoUuid: string | null;
  /** Whether `fromUuid` was recorded as a pointer (both rows had a uuid) */
  pointer: boolean;
  /**
   * The merged-away book's object, relative to the user's storage prefix, when
   * that row was marked as stored. Only a candidate, settled once committed
   * against storage (`synced` can be true with no object behind it): deleted
   * when the survivor's object is there, taken by the survivor when the
   * survivor has none and this one is there
   */
  moverFile: string | null;
  /** The survivor's object when `moverFile` is set and the survivor was marked as stored */
  survivorFile: string | null;
}

export interface KeyRewriteResult {
  moved: LibraryItemMovedDB[];
  merges: KeyRewriteMerge[];
}

/** A move, rename or folder_in_out: the rows it rewrote, and its merges in the POST /uuids shape */
export interface MoveResult {
  moved: LibraryItemMovedDB[];
  conflicts: ItemMatchPayload[];
}