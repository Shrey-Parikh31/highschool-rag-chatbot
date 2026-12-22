// Shapes shared by the server and the browser.
//
// These exist because the two used to agree by convention: the chat endpoint
// wrote {"t":"delta"} lines and App.jsx read them, and nothing checked that the
// two still matched. Now one definition is imported by both ends.

export type Role = "student" | "teacher";
export type Scope = "shared" | "staff";

/** A turn in a conversation, as both the UI and the database see it. */
export interface Message {
  from: "user" | "bot";
  text: string;
  /** Documents the answer was grounded in, display names. */
  sources?: string[];
  /** Set while the answer is still arriving, so the UI can hold off saving. */
  streaming?: boolean;
  /** A failed request shown in the transcript; never persisted. */
  isError?: boolean;
  /** The role the server granted for this answer, not the one the UI asked for. */
  role?: Role;
}

/** One line of the chat endpoint's newline-delimited JSON reply. */
export type ChatEvent =
  | { t: "delta"; text: string }
  | { t: "error"; error: string }
  | {
      t: "done";
      role: Role;
      model: string;
      sources: string[];
      grounded: boolean;
      truncated?: boolean;
    };

/** What streamFromAI hands back once the stream closes. */
export interface ChatReply {
  role: Role;
  model: string;
  sources: string[];
  grounded: boolean;
  truncated?: boolean;
}

/** A staff credential travelling with a request. Either half may be absent. */
export interface StaffCredentials {
  passcode?: string;
  idToken?: string;
}

/** A verified Google identity. Never built from anything the client claimed. */
export interface Identity {
  sub: string;
  email: string;
  name: string;
}

export interface SignedInUser {
  name: string;
  email: string;
  picture: string;
  via: string;
  /** Google only: the raw token the server can verify. */
  idToken?: string;
}

export interface StoredDocument {
  name: string;
  displayName: string;
  sizeBytes: number;
  createTime?: string;
  state?: string;
  scope?: Scope;
}

export interface ConversationSummary {
  id: string;
  updatedAt: string;
  messageCount: number;
  opener: string;
}

export interface SavedConversation {
  id: string;
  messages: Message[];
}

/** One question lifted out of a worksheet PDF. */
export interface WorksheetQuestion {
  number: string;
  text: string;
  marks: number;
}

export interface WorksheetResult {
  ok: true;
  title: string;
  pages: number;
  model: string;
  questions: WorksheetQuestion[];
}
