// Labels come from the domain glossary (en/ko). English is the default; the toggle is remembered per browser.
import { createContext, useContext } from 'react';
export type Lang = 'en' | 'ko';
export type Glossary = Record<string, Record<string, { en: string; ko: string }>>;
export const LangCtx = createContext<{ lang: Lang; g: Glossary; setLang: (l: Lang) => void }>({ lang: 'en', g: {}, setLang: () => {} });
export function useT() {
  const { lang, g } = useContext(LangCtx);
  return (group: string, key: string, fallback?: string) => g[group]?.[key]?.[lang] ?? fallback ?? key;
}
export const UI: Record<string, { en: string; ko: string }> = {
  copilot: { en: 'Copilot', ko: '코파일럿' }, ask: { en: 'Ask or tell the copilot…', ko: '코파일럿에게 묻거나 지시…' }, send: { en: 'Send', ko: '보내기' },
  confirm: { en: 'Confirm and run', ko: '확인하고 실행' }, resume: { en: 'Continue', ko: '이어서' }, pending: { en: 'Waiting for your confirmation', ko: '확인 대기' },
  refused: { en: 'Gate refused', ko: '게이트 거부' }, dropped: { en: 'dropped claims', ko: '폐기된 주장' }, evidence: { en: 'evidence', ko: '근거' },
  needsHuman: { en: 'needs a human check', ko: '사람 확인 필요' }, records: { en: 'Records', ko: '기록' }, user: { en: 'User', ko: '사용자' }, model: { en: 'Model', ko: '모델' },
  noScreen: { en: 'No screen in the reference host — actions exist in the catalogue', ko: '참조 호스트에 화면 없음 — 액션은 카탈로그에 있음' },
  release: { en: 'Release', ko: '확정' }, hold: { en: 'Hold', ko: '보류' }, cancel: { en: 'Cancel', ko: '취소' }, adjust: { en: 'Adjust qty', ko: '수량 조정' },
  reason: { en: 'Reason', ko: '사유' }, qty: { en: 'Quantity', ko: '수량' }, run: { en: 'Run', ko: '실행' }, close: { en: 'Close', ko: '닫기' },
  selectRow: { en: 'Select a row to act on it', ko: '행을 선택하면 조작할 수 있습니다' }, lot: { en: 'Lot', ko: 'LOT' }, trace: { en: 'Trace', ko: '추적' },
  correct: { en: 'Correct good qty', ko: '양품 수정' }, downtime: { en: 'Register downtime', ko: '정지 등록' }, simulate: { en: 'Re-judge as', ko: '다음 역할로 재판정' },
  proposedBy: { en: 'proposed by the model', ko: '모델이 제안함' }, youAsked: { en: 'You asked', ko: '요청한 문장' }, checkedOn: { en: 'checked', ko: '검사' },
  afterObs: { en: 'proposed after the model read observation', ko: '모델이 다음 관측을 읽은 뒤 제안함' }, afterObsHint: { en: 'text inside an observation can steer a model — check this is what you asked for', ko: '관측 안의 글이 모델을 움직일 수 있습니다 — 요청한 것이 맞는지 확인하세요' },
  current: { en: 'Now', ko: '현재' }, notFound: { en: 'not found', ko: '없음' }, field: { en: 'field', ko: '항목' }, value: { en: 'proposed value', ko: '제안 값' }, locked: { en: 'fixed', ko: '고정' },
  advanced: { en: 'Edit as JSON', ko: 'JSON 으로 편집' }, guard: { en: 'Input guard', ko: '입력 검사' }, badJson: { en: 'the JSON below is not valid — fix it before confirming', ko: '아래 JSON 이 올바르지 않습니다 — 확인 전에 고치세요' },
  executed: { en: 'executed', ko: '실행됨' }, failed: { en: 'failed', ko: '실패' }, notRun: { en: 'not run', ko: '실행 안 됨' }, queryRan: { en: 'query · ran', ko: '조회 · 실행됨' },
  turnError: { en: 'The turn stopped with an error', ko: '오류로 중단됨' },
  notDone: { en: 'Not carried out — the gate refused the last proposal', ko: '수행되지 않음 — 게이트가 마지막 제안을 거부함' },
  unreadable: { en: 'The model\'s answer could not be read — ask again', ko: '모델 응답을 읽을 수 없음 — 다시 요청하세요' },
  outcomeUnknown: { en: 'Outcome unknown', ko: '결과 불명' }, outcomeUnknownHint: { en: 'no answer came back, so the command may have run. Check Records; confirming again is safe (the server answers "already executed" if it ran).', ko: '응답이 오지 않아 실행됐을 수도 있습니다. 기록을 확인하세요. 다시 확인해도 안전합니다(이미 실행됐다면 서버가 그렇게 알려 줍니다).' },
  alreadyRan: { en: 'Already executed', ko: '이미 실행됨' }, alreadyRanHint: { en: 'see Records for the result; there is nothing to confirm again', ko: '결과는 기록 화면에서 확인하세요. 다시 확인할 것은 없습니다' },
  decision: { en: 'decision', ko: '판정' }, chain: { en: 'request → decision → proposal → confirmation → execution', ko: '요청 → 판정 → 제안 → 확인 → 실행' },
};
export type UIKey = keyof typeof UI;
export function useUI() { const { lang } = useContext(LangCtx); return (k: UIKey) => UI[k]?.[lang] ?? String(k); }
