# scopeburn

[English](README.md) · 한국어

**로드맵 번업과 Claude Code 사용량을 한 화면에.** Claude Code로 혼자 개발하는 사람을 위한 도구입니다.

토큰을 세는 도구는 많습니다. scopeburn은 그 토큰을 진행 상황과 묶습니다. 프로젝트마다 이런 질문에 답합니다.

- 할 일이 끝내는 속도보다 빨리 늘고 있나?
- 하기로 정해 놓고 시작도 안 한 항목은 뭔가?
- 로드맵 항목 하나에 Claude를 얼마나 썼나?
- 남은 일을 끝내려면 얼마, 5시간 구간 몇 번이 드나?

모두 내 컴퓨터 안에서 돌아갑니다. Claude Code가 남기는 기록(`~/.claude/projects`)과 `ROADMAP.md` 파일만 읽습니다.
**네트워크 요청을 하지 않고**, 사용 통계도 보내지 않습니다.
예외로 실시간 한도 확인을 명시적으로 켜면(기본 꺼짐), 프롬프트를 보낼 때 최대 30분에 한 번 사용자의 `claude` CLI가 Anthropic에 짧은 Haiku 메시지를 보내며 소량의 한도를 씁니다. scopeburn은 로그인 토큰을 읽지 않습니다.

![scopeburn 대시보드: 사용액, 남은 범위, 5시간 구간, 프로젝트별 번업](docs/img/dashboard-overview-ko.png)

*(데모 데이터. `dev/demo-data.mjs`로 만들었습니다.)*

## 바로 시작

```bash
npx scopeburn usage              # 지난 30일 프로젝트별 사용액
npx scopeburn init               # 이 저장소의 git 이력으로 ROADMAP.md 초안 만들기
npx scopeburn roadmap            # 번업, 대기 항목, 항목별 비용, 끝내는 데 드는 비용
npx scopeburn report --open      # 인터랙티브 대시보드 (HTML 파일 하나)
```

### Claude Code에서

플러그인(스킬 + 프롬프트 훅)을 설치합니다.

```
/plugin install scopeburn --marketplace rorena15/scopeburn
```

이전 버전의 Claude Code에서는 `/plugin marketplace add rorena15/scopeburn` 다음에 `/plugin install scopeburn@scopeburn`.
플러그인 기능을 쓰지 않으려면 `npx scopeburn skill install`.

그다음 *"프로젝트들 어떻게 돼 가?"* 라고 묻거나 `/scopeburn`을 실행합니다.
작업하는 동안 스킬이 `ROADMAP.md`도 최신으로 유지합니다.

## ROADMAP.md

```markdown
# ROADMAP · my-app
stage: beta

## v1
- [x] {auth} 로그인 ~M @decided(2026-09-01) @done(2026-09-03)
- [ ] {sync} 오프라인 동기화 ~L @decided(2026-09-02) @start(2026-09-05)
  - [x] {sync.pull} 받기 ~M
  - [ ] {sync.push} 보내기
- [ ] {share} 공유 링크 ~S @decided(2026-09-04) @start(2026-09-06) @paused(2026-09-08)
- [-] {themes} 테마 변경 ~L @cut(2026-09-07) — v1에서 뺌
```

- `- [ ]` 남음, `- [x]` 완료, `- [-]` 잘라냄. 맨 아래 항목만 셉니다.
- `{ID}`는 이력과 비용 추적의 열쇠입니다. 바꾸지 마세요. ID가 없는 항목도 제목으로 추적됩니다.
- 크기는 점수입니다. `~S` 1, `~M` 2(기본), `~L` 4, `~XL` 8.
- 날짜는 넣지 않아도 됩니다. 넣으면 지난 번업을 다시 그려서 첫날부터 차트가 나옵니다. 없으면 파일의 git 이력으로 채웁니다.
- `@paused`를 붙이면 무언가를 기다리는 동안 그 항목에 비용이 붙지 않습니다.
- 커밋 메시지에 `{ID}`를 넣으면 그 커밋의 Claude 사용량이 정확히 그 항목으로 갑니다.

## 명령

| 명령 | 하는 일 |
|---|---|
| `usage` | 프로젝트·날짜·모델별 토큰과 API 기준 금액. 같은 세션이면 ccusage와 값이 같습니다. |
| `usage --provider claude\|codex\|agy\|all` | AI별 토큰 비교 (기본 Claude). Codex·agy는 금액으로 환산하지 않습니다. |
| `record -- <명령...>` | 출력·종료 코드를 전달하고 숫자 사용량만 저장합니다. 예: `record -- agy --output-format json ...`. |
| `roadmap [저장소…]` | 범위와 완료, 14일 증가 비율, 대기·진행 중 항목, 항목별 사용액, 끝내는 데 드는 비용 |
| `limits` | 5시간·주간 구간의 사용액, 소모 속도, 추정 한도와 닿는 시각 |
| `limits --live` | 실시간 확인이 켜져 있으면 30분 제한과 무관하게 CLI로 한 번 갱신하고 한도를 출력 |
| `config --live-limits on\|off` | VS Code에서도 백그라운드 한도 확인을 켜거나 끕니다. 명시적 동의가 필요하며, 비대화형 실행은 `--yes`도 필요합니다. 끄면 훅과 동의를 삭제합니다. |
| `report` / `serve` | 인터랙티브 대시보드를 HTML 파일 하나로, 또는 `127.0.0.1`에서 실시간으로 |
| `init` | `ROADMAP.md` 틀 |
| `calibrate <5h%> [주간%]` | `/usage`에 나온 값을 기록해 요금제 한도를 추정 |
| `config --statusline on\|off` | Claude Code 상태줄로 5시간·주간 %를 자동 기록 (Pro/Max). 이미 쓰던 상태줄은 감싸서 유지합니다. `--record-limits off`는 상태줄은 두고 기록만 끕니다. `statusline install\|uninstall`과 같습니다. |
| `config` | 과금 방식(`subscription` 또는 `api`), 요금제, 월 요금, 표시 통화 |
| `config --handoff-hint on\|off` | Claude 한도가 높고 최근 Codex 표본에 여유가 있으면 다음 구현을 Codex로 넘기도록 알립니다(기본 on). prompt/live 훅은 재설정 창·사용량 구간마다 한 번, limits와 대시보드는 조건이 맞을 때마다 표시합니다. |

재설정 시각이 있는 주간 표본이 쌓이면 `roadmap`에 주간 한도 대비 예상 %와 이번 주에 가능한 앞쪽 항목을 표시합니다. 진행 중인 항목이 우선이며, 각 프로젝트의 fits는 공유하는 남은 한도 전체를 기준으로 독립 계산합니다. `--items`는 `% wk`를, `--json`은 기존 프로젝트 키를 유지하면서 `_weekly`, projection의 `weekPct`·`fitsThisWeek`, `costs.byItemWeekPct`를 추가합니다. 한도 추정 표본이 3개 미만이면 대략값임을 표시합니다. 훅은 calibration 끝부분과 `codex-limits-latest.json`만 읽으며, Codex 로그를 읽는 명령과 live probe가 요약을 로컬에서 갱신합니다.
| `doctor` | 파서·귀속 진단. 이슈에 그대로 붙여도 안전합니다. |
| `hook install` | 계획·설계·결정을 말하면 Claude에게 `ROADMAP.md`에 적으라고 알려 줍니다 (UserPromptSubmit 훅, LLM 없이 낱말만 확인) |

## 사용량을 나누는 방법

1. **프로젝트로.** 응답마다 그 응답의 도구가 건드린 파일이 속한 git 저장소로 보냅니다. 파일 경로가 없는 응답은 같은 턴, 그다음 같은 세션을 따릅니다.
   저장소 여러 개를 담은 폴더 안에서는 git이 아닌 하위 폴더도 프로젝트로 셉니다.
2. **로드맵 항목으로.** `{ID}`가 붙은 커밋은 직전 커밋 이후의 사용량을 가져갑니다. 그 밖에는 시각 *t*의 사용량을 그때 진행 중이던 항목들에 크기 비율로 나눕니다. 남는 것은 *로드맵 밖*으로 표시합니다.
3. **금액으로.** 공식 API 단가(`data/prices.json`, 확인 날짜 포함)를 씁니다. 구독이라면 청구액이 아니라 *API로 썼다면 얼마인지*를 보여 주는 값입니다.

구독 한도는 토큰 수로 공개되지 않습니다. scopeburn은 `/usage` 퍼센트와 같은 구간의 로컬 API 기준 사용액을 짝지어 한도를 추정합니다.
웹 앱이나 다른 컴퓨터에서 쓴 양이 있으면 추정치가 낮게 나오고, 표본 사이의 차이로 그 정도가 드러납니다.

## 개인정보

- 기록에서 사용량 숫자, ID, 시각, 경로 형태의 도구 입력만 읽습니다. 대화 내용은 저장하지 않습니다.
- 대시보드에는 숫자, 프로젝트 이름, 로드맵 항목 제목이 들어갑니다. 공유하기 전에 `--redact`로 이름과 제목을 가릴 수 있습니다.

## 라이선스

MIT
