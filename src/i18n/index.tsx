// Language resolution + a small context/hook so App.tsx, TransferView.tsx and
// TrayPanel.tsx (separate renderer) can all translate without prop-drilling.

import { createContext, useContext, useMemo, type ReactNode } from 'react'
import type { AppLanguage } from '../../shared/types'
import { en, tr } from './strings'

export type Lang = 'en' | 'tr'

/** 'system' resolves from the OS locale (navigator.language) at render time. */
export function resolveLanguage(setting: AppLanguage): Lang {
  if (setting === 'en' || setting === 'tr') return setting
  const nav = (navigator.language || '').toLowerCase()
  return nav.startsWith('tr') ? 'tr' : 'en'
}

function format(dict: Record<string, string>, key: string, args: (string | number)[]): string {
  let s = dict[key] ?? key
  args.forEach((a, i) => {
    s = s.split(`{${i}}`).join(String(a))
  })
  return s
}

/** Standalone translator, usable without a provider (e.g. by App.tsx for its own JSX). */
export function t(lang: Lang, key: string, ...args: (string | number)[]): string {
  return format(lang === 'tr' ? tr : en, key, args)
}

interface I18nContextValue {
  lang: Lang
  t: (key: string, ...args: (string | number)[]) => string
}

const I18nContext = createContext<I18nContextValue>({ lang: 'en', t: (key) => key })

export function I18nProvider({ lang, children }: { lang: Lang; children: ReactNode }) {
  const value = useMemo<I18nContextValue>(() => ({ lang, t: (key, ...args) => t(lang, key, ...args) }), [lang])
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext)
}
