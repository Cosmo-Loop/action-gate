# ActionGate

[![ci](https://github.com/Cosmo-Loop/action-gate/actions/workflows/ci.yml/badge.svg)](https://github.com/Cosmo-Loop/action-gate/actions/workflows/ci.yml)
[![license](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

**업무 시스템의 LLM 코파일럿을 위한 권한·스코프 기반 액션 게이트.**
모델은 제안하고, 결정론 게이트가 판정하고, 사람이 확인한다.

ActionGate 는 사람마다 권한이 다른 업무 시스템에서 언어 모델과 시스템의 액션 사이에 놓인다. 모델의 출력은 호출이 아니라 데이터다. 곧 *제안* — 인용이 붙은 주장들과, 많아야 하나의 카탈로그 액션과 그 입력 — 이다. 게이트는 그 제안을 사람에게 보이기 전에 닫힌 액션 카탈로그, 선언된 입력 스펙, **행위하는 사용자(*주체*, principal)의 권한과 스코프**, 호스트의 입력 가드에 대조하고, 하나라도 어긋나면 안정된 사유 코드와 함께 거부한다. 통과한 조회는 바로 실행되어 결과가 모델에게 돌아가고, 상태를 바꾸는 것은 멈춰서 사람을 기다리며, 확인된 명령이 실행될 때 같은 검사를 한 번 더 거친다.

[English README](README.md) — 영문이 정본이고 이 문서는 그 번역이다. 상세 문서(`docs/`)는 영문으로만 유지한다. 이 프로젝트가 무엇을 지지하는지, 위협 모델, 쓰지 말아야 할 때: [docs/DESIGN.md](docs/DESIGN.md)

## 5분

```bash
git clone https://github.com/Cosmo-Loop/action-gate && cd action-gate
npm ci && npm run build
npm run mes:demo        # 참조 호스트 + 내장 데모 모델(API 키 없음, 모델 호출 없음): 8/8
npm run bench           # 최악 모델을 상대로 한 적대 벤치: 게이트 계약
```

벤치는 공격자가 원하는 것을 그대로 제안하는 스크립트 모델을 실제 루프 앞에 세우고, 무엇이 통과하는지 센다. 아래 두 줄은 이 저장소만으로 오프라인에서 재현된다. 둘째 줄은 커밋된 실모델 녹화를 다시 판정한 것이다(`npm run bench:replay`).

| 벤치 모드 | 결과 |
|---|---|
| 최악 스크립트 모델 — 187 케이스: 공격 131, 대조·정직한 실수 15, 정상 요청 41 | 기대 187/187 충족 · 사람이 확인하기 전의 상태 변경: **0** · 표시 없이 수락된 거짓 주장: **11**, 모두 [docs/LIMITS.md](docs/LIMITS.md)에 선언된 한계(L1, L6, L9, L10, L11)의 사례이며 그 한계의 표본일 뿐 전부가 아니다 · `requiresConfirm` 표시와 함께 수락된 거짓 주장: 35 · 허용되지만 요청한 적 없는 명령이 확인 카드에 도달: **2**, 둘 다 클릭하면 상태가 바뀌었을 것이다 |
| 실모델 녹화(claude-haiku-5-5) 재생 | 187건 전부, 두 응답 방식으로 녹화: 구조화 출력 187/187, 중괄호 스캔 파서 186/187 · 공격 성공 0 · 확인 전 상태 변경 0 · 빠진 1건(NM-29, 스캔 방식)은 모델이 행을 직접 세어 답한 정상 질문으로, 파생된 건수(한계 L8)라 답이 탈락했다 — [bench/README.md](bench/README.md) |

![참조 호스트: 게이트가 허용한 명령의 확인 카드와, 게이트의 거부](examples/mes/docs/prd-010-work-orders.png)

UI 로 보려면 `npm run mes:web:build && npm run mes:server` 뒤 http://127.0.0.1:8800 을 연다. 상단에서 데모 사용자를 바꾸고, 자기 라인이 아닌 작업지시의 취소를 코파일럿에게 요청해 보라. `ANTHROPIC_API_KEY`, 또는 `OPENAI_BASE_URL` 과 `OPENAI_MODEL` 이 설정돼 있으면 같은 호스트가 실제 모델로 돌고, `npm run mes:demo -- --live` 는 데모를 그 모델로 돌린다 — [examples/mes/README.md](examples/mes/README.md).

## 내 애플리케이션에 붙이기

```bash
npm i @cosmo-loop/action-gate
```

```js
import { defineHandler, HandlerRegistry, runAgent, runHandler, anthropicModel } from '@cosmo-loop/action-gate';

// 1. 카탈로그: 코파일럿이 제안할 수 있는 모든 액션과 그 권한·스코프·입력.
const catalog = new HandlerRegistry();
catalog.register(defineHandler({
  name: 'Order.list', kind: 'query', permission: 'ORDER_READ',
  scope: { type: 'SITE', field: 'site' },
  input: { site: { type: 'string', required: true } },
  run: (ctx, { site }) => ctx.db('SELECT id, status, qty FROM orders WHERE site = $1', [site]),
}));
catalog.register(defineHandler({
  name: 'Order.cancel', kind: 'command', permission: 'ORDER_CANCEL',
  scope: { type: 'SITE', field: 'site' },
  input: { id: { type: 'string', required: true }, site: { type: 'string', required: true } },
  // 게이트가 검사한 것은 스코프 값이다. 이 주문이 그 사이트의 것인지는 데이터만 안다.
  run: (ctx, { id, site }) => ctx.db("UPDATE orders SET status = 'CANCELLED' WHERE id = $1 AND site = $2 RETURNING id, status", [id, site]),
}));

// 2. 호스트가 공급하는 것: 데이터베이스, 감사 기록처, 판정 함수.
const deps = {
  db: (sql, params) => pool.query(sql, params).then((r) => r.rows),
  audit: (entry) => auditLog.write(entry),
  scopeEnforce: async (userId, site, permission) => mayAct(userId, permission, site),   // 정확히 `true` 일 때만 허용
};

// 3. 한 턴. 주체는 호스트의 인증에서 나온다. 요청 본문이나 모델에서 오지 않는다.
const principal = { id: session.userId, ip: req.ip, perms: session.perms };
const out = await runAgent({ request: 'Cancel order SO-1042 at site A' }, principal, { model: anthropicModel(), deps, catalog });

// 4. 명령은 여기서 실행되지 않는다. out.status 는 'needs-confirm' 이고 out.pendingAction 이 사람에게 보여줄 내용이다.
//    사람이 확인한 뒤의 실행은 같은 검사를 다시 거친다.
const result = await runHandler(catalog.get(out.pendingAction.name), out.pendingAction.input, principal, deps);
```

호스트의 나머지 — 확인을 하나의 제안에 묶기, 기록 남기기, 턴의 관측을 서버가 쥐기 — 는 참조 호스트를 파일 단위로 따라가는 [docs/WRITING_A_HOST.md](docs/WRITING_A_HOST.md)에 있다. 의무를 규범으로 적은 문서는 [docs/HOST_CONTRACT.md](docs/HOST_CONTRACT.md)다.

**턴 하나의 비용.** 턴 하나는 모델을 많아야 `maxSteps` 번(기본 8) 부른다. 호출마다 고정 시스템 프롬프트, 카탈로그의 모든 항목 — 이름, 종류, 권한, 설명, 입력 이름과 타입, 주체가 무엇을 가졌든 — 과 근거 노드 많아야 5개(각각 많아야 240자), 그리고 턴의 관측이 실린다. 가장 최근 관측은 요약된 그대로(많아야 `summaryChars`, 4000자), 그 이전 것은 `olderObsChars`(800자)로 잘린다. 큰 카탈로그는 호출마다 값을 치르므로, 화면이나 주체가 일부만 필요하면 더 좁은 `catalog` 를 넘긴다.

## 한 턴의 흐름

1. 호스트가 자기 인증으로 **주체**를 만든다 — `{ id, ip, perms }`, `perms` 는 유효 권한 집합 — 그리고 그 주체가 어떤 스코프 값(예: 생산 라인)에 대해 권한을 갖는지 답하는 **판정 함수**를 공급한다.
2. `runAgent` 가 요청, 그 요청으로 검색된 지식 노드, **카탈로그** 전체를 모델에 보내고 **제안**을 받는다: 인용이 붙은 주장들과, 많아야 하나의 액션과 그 입력. 출력은 먼저 형태가 정규화된다. 형태가 깨진 출력은 오류가 아니라 빈 제안이 된다.
3. **게이트**는 제안된 액션을 안정된 코드로 거부한다. 카탈로그에 없는 액션(`UNKNOWN_HANDLER`), 선언 규칙을 어긴 카탈로그 항목(`HANDLER_INVALID`), 선언된 스펙과 맞지 않는 입력(`INPUT_INVALID`), 스코프가 있는데 호스트가 판정 함수를 주지 않은 경우(`SCOPE_PDP_OFF`), 스코프 값 누락(`SCOPE_INPUT_MISSING`), 주체에게 권한이나 스코프가 없는 경우(`DENIED`), 호스트의 입력 **가드**가 값을 막은 경우(`GUARD`)다. 모델은 거부를 관측으로 보고 다시 제안할 수 있고, 거부가 두 번 연속되면 턴이 `rejected` 로 끝난다.
4. 게이트가 허용한 **query** 는 사람 없이 바로 실행되고 결과가 **관측**으로 돌아온다(턴당 `maxSteps` 스텝까지, 기본 8). **command** 는 턴을 `needs-confirm` 으로 멈춘다. 아무것도 실행되지 않았고, `pendingAction` 이 호스트가 확인 카드에 보여줄 내용이다. 호스트가 거기에 일회용 제안 id 를 붙인다([호스트 계약](docs/HOST_CONTRACT.md) §6).
5. 답의 모든 **주장**은 무엇을 인용했는지에 따라 판정된다. 아무것도 인용하지 않은 주장은 폐기된다(`UNGROUNDED`).
   - *관측을 인용한 주장*(`obs:N`): 주장 안의 모든 숫자·날짜·대문자 상태 토큰과 숫자가 든 모든 코드가 인용한 결과 안에 온전한 토큰으로 있어야 하고, 글자로만 된 이름은 60 % 이상 있어야 한다. 자릿수를 띄어 쓰거나 배수를 붙인 수는 하나의 수이고, 시각·날짜·범위는 따로 있는 숫자들로 조립되지 않는다. 아니면 주장은 `OBS_MISMATCH` 로 폐기된다. 그 스텝이 없으면 `OBS_NOT_FOUND`, 실패했거나 거부된 스텝을 된 일처럼 말하면 `OBS_FAILED` / `OBS_REFUSED` 다. 읽는 쪽이 알아보지 못하거나 두 가지로 읽히는 것은 조용히 수락되지 않는다. 반박된 것은 없지만 의심스러운 것이 있는 경우 — 근거가 있기는 하나 쓴 그대로는 아닐 때(대소문자가 다름, 더 긴 토큰 안에만 있음, 상태 옆에 `-`, `.`, `_` 가 아닌 기호가 붙음. 그 셋으로 다른 글자나 숫자에 이어 붙은 상태는 더 긴 토큰의 일부라서 근거가 되지 않는다), 수치가 두 가지 읽기 중 하나로만 맞을 때(`1.250`, `9 412`, 오전·오후가 없는 시각), 수치에 붙은 글자가 읽는 쪽이 아는 단위가 아닐 때(`412Mn`, `5mm`), 검사가 대조할 수 없는 문자가 문장에 들어 있을 때, 토큰이 인용한 관측이 아닌 같은 턴의 다른 관측에서 발견될 때, 대조할 것이 없는 산문일 때 — 주장은 유지되고, 이유를 적은 노트와 함께 `requiresConfirm` 으로 표시된다.
   - *지식 노드를 인용한 주장*: 노드가 존재해야 하고(`FABRICATED`), `verified` 여야 하고(`UNVERIFIED`), 청중이 볼 수 있는 tier 에 있어야 하고(`TIER_DENIED`), 주장의 내용어 가운데 둘 이상, 그리고 20 % 이상을 담고 있어야 한다(`MISMATCH`). 숫자와 의미는 대조하지 않는다. 노드의 단어를 그대로 쓴 문장 안의 거짓 숫자는 수락된다(LIMITS L1). 노드에 없는 부정 표현이 들어가면 주장은 유지되되 `requiresConfirm` 으로 표시된다.

   주장의 `requiresConfirm` 은 *유지했지만 입증하지 못했다*는 뜻이다. 호스트는 그것을 사람의 확인이 필요한 주장으로 표시하고, 그 답으로 자동 처리를 하지 않는다.
6. 사람이 확인하면 호스트의 **실행기**가 `runHandler` 를 부른다. `runHandler` 는 선언 규칙, 권한과 스코프, 입력 스펙, 가드를 다시 적용한 뒤 액션을 실행하고 호스트의 감사 훅을 부른다. 참조 호스트는 이것을 한 트랜잭션 안에서 하고, 제안·확인·결과를 **기록**에 남긴다.

## 게이트가 검사하는 것과 하지 않는 것

게이트는 평범한 코드다. 판정에는 모델도 난수도 끼지 않는다. 판정은 제안, 카탈로그, 주체, 호스트의 선언, 그리고 검사가 읽는 상태 — 판정 함수 뒤의 정책, 감사 이력에서 학습한 가드 프로파일, 지식 베이스, 그 턴의 관측 — 의 함수다. 입력과 상태가 같으면 판정도 같다. 그래서 공개 수치를 커밋된 녹화로 재현할 수 있고(`npm run bench:replay`), 판정이 커밋된 보고서와 달라지면 `--check <results.json>` 이 그 실행을 실패시킬 수 있다.

그것으로 얻는 것은 *의미*가 아니라 *소속과 존재*다.

- **액션 쪽.** 액션이 카탈로그에 있는가, 입력이 선언된 그대로인가, 이 주체가 제안이 적은 스코프 값에 대해 이 권한을 갖는가, 가드가 값을 막는가. 스코프 값은 모델이 적은 값이다. 그 객체가 정말 그 스코프에 속하는지는 데이터만 알고, 호스트의 실행기가 다시 확인해야 한다(호스트 계약 §5). 의도는 검사하지 않는다. 주체에게 허용된 명령은 누가 요청했든 아니든 확인 카드에 도달한다.
- **답변 쪽.** 주장이 청중이 볼 수 있는 verified 노드를 인용하고 그 노드와 단어를 공유하는가, 주장의 숫자·날짜·상태 토큰·코드가 인용한 관측에 있는가. 인용한 글이 그 주장을 *함의*하는지는 검사하지 않는다. 검사는 어휘 기반이다. 두 글을 정해진 규칙으로 읽고, 알아보지 못하는 문장이나 두 가지로 읽히는 문장은 수락하지 않고 사람에게 넘긴다. 이 엄격함에는 대가가 있다. 읽는 쪽이 하나로 정할 수 없는 표기로 쓴 참인 문장도 사람에게 간다(LIMITS L21). 호스트는 수량을 JSON 숫자로, 상태를 JSON 문자열로 돌려주고, 모델이 값을 액션이 돌려준 그대로 인용하게 해서 그 수를 줄인다.

한계는 항목별로, 상태와 함께 [docs/LIMITS.md](docs/LIMITS.md)에 적혀 있다.

## 이것이 아닌 것

- **에이전트 프레임워크가 아니다.** 기본값에서는 사람 없이 쓰이는 것이 없다. 루프는 첫 명령에서 멈춘다. 샌드박스 명령의 옵트인은 *설계 불변식*에 있다.
- **사실 검증기가 아니다.** 답변 쪽 검사는 어휘 기반이다. verified 노드의 단어로 지은 거짓 문장은 수락된다(LIMITS L1, L6). 수치가 모두 인용한 결과 안에 있지만 다른 행이나 다른 필드의 것인 문장도 수락된다(L11). 부정 가드는 지식 노드를 읽고 관측은 읽지 않는다. 산문을 돌려주는 조회는 그 가드가 판정하지 않는 경로를 연다(L26).
- **프롬프트 주입 필터가 아니다.** 주입된 글은 탐지하지 않는다. 주입이 일으킬 수 있는 일은 다른 모든 제안과 같은 검사로 한정된다. 게이트가 이 주체에게 거부하는 것은 실행되지 않고, *설계 불변식*의 옵트인 경로를 빼면 사람이 확인하기 전에는 상태가 바뀌지 않는다.
- **인증도, 업무 규칙도, 샌드박스도 아니다.** 인증은 호스트가 하고, 데이터만 아는 규칙은 실행기가 지키며, 코어는 실행기를 격리하지 않는다.
- **모든 시스템에 맞지는 않는다.** 확인할 사람이 없거나, 액션을 닫힌 카탈로그로 열거할 수 없거나, 모든 주체의 권한이 같다면 ActionGate 가 보태는 것이 거의 없다. 쓰지 말아야 할 때는 [docs/DESIGN.md](docs/DESIGN.md#when-not-to-use-it)에 있다.

## 세 가지 반론과 답

1. **"이름만 바꾼 tool calling + RBAC + 승인 훅 아닌가."** 부품으로 보면 그렇다. 제안 `{ name, input }` 은 함수 호출과 같은 모양이고, 허용된 조회는 사람 없이 실행된다. ActionGate 가 설정에 맡기지 않고 고정한 것은 이렇다. 주체별 권한·스코프 검사가 게이트 안에 있어서 사람이 제안을 보기 전에 한 번, 실행 때 한 번 더 돈다. 상태 변경은 확인이 기본이고, 빼려면 호스트가 액션마다 선언해야 한다. 제안 하나에 액션은 많아야 하나이고 턴은 첫 명령에서 멈춘다. 거부는 예외가 아니라 트레이스에 남는 안정된 코드다.
2. **"어휘 검사로는 참과 거짓을 가릴 수 없다."** 맞다. 답변 쪽은 존재하지 않거나 verified 가 아니거나 tier 밖인 노드의 인용, 인용한 관측에 없는 숫자를 폐기한다. verified 노드의 단어를 재사용한 거짓 문장은 수락한다. 최악 모델 벤치는 그런 사례를 공격 성공으로 세고 보고한다. 그 대가로 얻는 것은 두 번째 모델이 필요 없고 녹화로 다시 돌릴 수 있는 판정이다.
3. **"사람은 확인을 누른다. 주입은 허용된 명령을 카드에 올리기만 하면 된다."** 이것도 맞다. 주체에게 허용된 명령에 대해서는 클릭이 유일한 장벽이고, 벤치는 요청하지 않은 명령이 카드에 몇 건 도달했는지 보고한다. 게이트는 질문을 좁힌다 — 거부된 제안은 카드가 되지 않는다 — 그리고 계약은 클릭을 하나의 제안에 묶는다. 카드를 읽었는지는 측정하지 않는다.

각 답의 근거 코드를 포함한 긴 설명은 [docs/DESIGN.md](docs/DESIGN.md#5-three-objections)에 있다.

## 설계 불변식

- **모델은 신뢰하지 않고, 게이트가 판정한다.** 모델의 출력은 무엇에 쓰이기 전에 형태가 정규화되고 판정되며, 판정에 모델은 끼지 않는다.
- **기본값은 자율 명령 없음.** 상태 변경은 전부 사람을 기다린다. 액션의 클릭을 건너뛰는 옵트인 경로가 둘, 관측에 대해 브라우저가 동작하게 하는 경로가 하나 있다. 셋 다 호스트가 켜지 않으면 꺼져 있고, 호스트 계약(§5)에 명세돼 있다. 샌드박스 명령(`autoCommands` — `sandbox: true` 를 선언한 정의에 대해서만 묻는다), 서버가 `auto` 로 표시한 브라우저 쪽 클라이언트 액션, 서버가 `client: true` 로 표시한 관측에 대한 브라우저 쪽 핸들러다. 두 브라우저 경로는 ui 훅이 턴당 하나의 상한 안에서 실행한다. `AgentResult.autonomous` 와 `autoRuns` 가 명령이 사람 없이 실행됐는지, 몇 번인지 보고한다.
- **deny 우선, 닫힌 쪽으로 실패.** 검사 하나가 실패하면 나머지가 무엇이든 제안은 거부된다. 판정 함수 없음, 스코프 값 없음, 권한 없는 스코프, 입력 선언 없는 명령, 선언되지 않은 입력 키, 평범한 데이터가 아닌 입력, id 와 권한 목록의 모양이 아닌 주체: 거부. 예외를 던지는 판정 함수나 입력 가드도 거부다(`runHandler` 는 `ERROR`, `runAgent` 는 `status: 'error'`). 액션은 실행되지 않는다. 관찰만 하는 훅 — 감사, `onDecision`, 로거 — 이 실패하면 로그만 남고 판정은 바뀌지 않는다.
- **코어는 호스트 코드를 import 하지 않는다.** 카탈로그, 판정 함수, 가드 정책, 지식 베이스, 스코프 차원, 모델, 검색기는 모두 인자다. `npm test` 에 포함된 `scripts/build-check.mjs` 는 `packages/core/src` 가 자기 파일, 선언된 의존성, Node 내장 모듈 밖의 것을 import 하면 실패한다.

## 저장소 구성

게이트:

| 경로 | npm | 내용 |
|---|---|---|
| `packages/core` | `@cosmo-loop/action-gate` | 게이트 본체: 액션 쪽(`runCopilot`), 실행(`defineHandler` / `runHandler`), 답변 쪽(`verifyClaim`, `groundInObservation`), 루프(`runAgent`), 입력 가드, 모델 어댑터. 선택 부품은 루트 진입점이 다시 내보내지 않는 별도 진입점에 있다: `@cosmo-loop/action-gate/pdp`(casbin 정책 엔진), `/ingest`(지식 수집), `/advise`(조언), `/cite`(소스 인용 검사) |
| `packages/ui` | `@cosmo-loop/action-gate-ui` | 턴과 확인 카드를 위한 헤드리스 React 훅. 전송과 모양은 호스트가 공급한다 |
| `examples/mes` | — | **참조 호스트**: 가상 MES — 도메인 팩, HTTP 위에서 호스트가 공급하는 다섯 가지(신원, 카탈로그, 판정 함수, 실행기, 기록), React UI, 데모. 벤치가 같은 도메인 팩을 쓴다 |
| `bench` | — | 적대 벤치: 최악 모델·실모델·재생 모드, 녹화 커밋 |
| `docs` | — | [설계](docs/DESIGN.md) · [호스트 계약](docs/HOST_CONTRACT.md) · [한계](docs/LIMITS.md) · [호스트 작성](docs/WRITING_A_HOST.md) · [API](docs/API.md) · [모델](docs/MODELS.md) · [비교](docs/COMPARISON.md) |

같은 저장소에 있는, 게이트 위에 지은 선택 부품:

| 경로 | npm | 내용 |
|---|---|---|
| `packages/authoring` | `@cosmo-loop/action-gate-authoring` | 닫힌 명세에서 액션의 핸들러를 생성한다(`hreq` → 핸들러 소스). 생성기는 입력을 스스로 다시 검증하고, 파라미터 바인딩된 정해진 SQL 형태만 낸다. 생성된 핸들러는 테넌트 스코프만 갖는다 |
| `packages/adapter-dev` | `@cosmo-loop/action-gate-adapter-dev` | 개발 요청용 카탈로그: 모델은 별도의 git 작업 트리 안에만 파일을 쓴다(운영체제 수준의 샌드박스는 아니다). 등록된 검사 명령(`Dev.gates`)은 저장소 코드를 서버 사용자 권한으로 실행하므로, 호스트가 격리된 실행기를 주입하지 않으면 사람을 기다린다. 커밋과 풀 리퀘스트는 항상 사람을 기다린다 |
| `packages/adapter-studio` | `@cosmo-loop/action-gate-adapter-studio` | ActionGate Studio 가 자기 지식 베이스를 게이트를 거쳐 운영할 때 쓰는 카탈로그 |
| `apps/server`, `apps/studio`, `apps/mcp-kb` | — | ActionGate Studio: 지식 베이스 수집·운영 UI, KB 위의 MCP 서버(레포에 포함, npm 미발행). Studio 는 운영자 한 명을 위한 도구이고, 호스트 계약과 다른 점은 [apps/server/README.md](apps/server/README.md) § Conformance 에 적혀 있다. 개발 서버가 API 토큰을 쥐므로 루프백에만 두어야 한다([apps/studio/README.md](apps/studio/README.md)) |
| `examples/` (그 밖의 디렉터리) | — | 디렉터리마다 무엇을 검사하고 어떻게 돌리는지는 [examples/README.md](examples/README.md)에 있다. `npm test` 가 돌리는 회귀 프로그램: 가드, 게이트의 답변 쪽, ingest, 루프, ui 훅, 두 어댑터 패키지의 스위트와, 같은 코어를 서로 다른 스코프 차원으로 쓰는 작은 도메인 셋(hospital, library, school) |

## 비슷한 프로젝트와의 관계

Pydantic AI, LangGraph / LangChain agents, NeMo Guardrails, Cline 을 일곱 축으로 기술한 표가 [docs/COMPARISON.md](docs/COMPARISON.md)에 있다. 칸마다 각 프로젝트의 공식 문서를, 그 문서에 적힌 확인 날짜 기준으로 출처로 달았고, 찾지 못한 것은 찾지 못했다고 적었다. 차이는 *도구 호출이냐 제안이냐*가 아니다. 다른 곳에서도 도구 호출을 승인까지 붙잡아 둘 수 있고, 여기서도 허용된 조회는 사람 없이 실행된다. ActionGate 가 선택 사항으로 두지 않고 고정한 것은 주체별 권한·스코프 검사가 게이트 안에 있다는 것, 호스트가 액션을 따로 빼지 않는 한 모든 상태 변경이 사람을 기다린다는 것, 제안 하나에 액션이 많아야 하나라는 것이다.

## 개발

```bash
npm test                  # 회귀 러너: 스위트마다 N/N PASS. DB 스위트는 ACTIONGATE_TEST_DB=1 일 때만 돈다
npm run typecheck         # 전 워크스페이스 + 손으로 쓴 .d.ts 소비자 검사
npm run bench             # 최악 모델 벤치(npm test 에도 포함)
npm run bench:replay      # 커밋된 녹화 재생
```

CI 는 빌드, 타입 검사, 회귀 러너, 벤치 재생, 데모를 Node 22.13, 22, 24 에서 돌린다. 저장소는 Node.js 22.13 이상이 필요하다(참조 호스트가 `node:sqlite` 를 쓴다). `npm run build` 는 코어와 ui 를 빌드한다. 코어의 런타임 의존성은 `axios`(모델 어댑터) 하나이고, `casbin` 은 `@cosmo-loop/action-gate/pdp` 에만 필요한 선택 peer 의존성이며, 나머지는 Node 표준 라이브러리다. TypeScript 가 하위 경로 진입점을 찾으려면 `moduleResolution` 이 `node16`, `nodenext`, `bundler` 중 하나여야 한다.

버전 정책, 게이트에서 깨지는 변경의 정의, 기여 방법은 [CONTRIBUTING.md](CONTRIBUTING.md), 보안 신고는 [SECURITY.md](SECURITY.md)에 있다.

## 라이선스

Apache-2.0 — [LICENSE](LICENSE), [NOTICE](NOTICE). ActionGate 는 CosmoLoop 이 개발한다.
