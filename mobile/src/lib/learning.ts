// Learning (core/learning.js on the server): what the phone reads for policies to sign, onboarding checklists,
// points & badges and the leaderboard. Making quizzes, the policy builder and the team's progress stay on the website.

export type SignStatus = 'signed' | 'due' | 'overdue';
export interface SignRow {
  pageId: string; title: string; version: number; due: string; status: SignStatus;
  at?: string; typedName?: string; onTime?: boolean; previousAt?: string | null;
}
export interface SignList { pages: SignRow[]; toSign: number; overdue: number }
export interface SignPage extends SignRow { body: string; onlyEnglish: boolean; required: boolean; history: { version: number; at: string; typedName: string }[] }

export interface ChecklistItem { kind: 'policy' | 'quiz'; id: string; title: string; done: boolean; at: string | null; sign?: boolean }
export interface Checklist {
  id: string; planName: string; dueDate: string | null; items: ChecklistItem[]; done: number; total: number; complete: boolean; overdue: boolean;
}

export type BadgeKey = 'firstQuiz' | 'quizPro' | 'perfect' | 'onTime' | 'onboarded' | 'caughtUp';
export interface Points {
  enabled: boolean; total?: number; recent?: number;
  badges?: { key: BadgeKey; need: number; have: number; earned: boolean }[];
}
export interface Board {
  enabled: boolean; visible: boolean; preview?: boolean; days?: number;
  rows: { userId: string; name: string; points: number; badges: number; rank: number }[];
}
