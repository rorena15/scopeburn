# 여러 AI 협업 지원 설계안 (초안 v0.1, 2026-12-20)

상태: **확정 (2026-12-20).** 5절 결정대로 구현합니다. 로드맵 항목 {multi}.

## 0. 누구를 위한 기능인가

Claude Code로 지휘하고 Codex·Gemini(agy) 같은 다른 AI에게 구현·리뷰를 나눠 맡기는 사람입니다.
이런 사람은 지금 scopeburn으로 일의 절반 정도만 봅니다. Claude 사용량만 세기 때문입니다.
경쟁 도구(ccusage 등)도 한 도구씩만 셉니다. **"한 로드맵 항목에 AI 여럿이 각각 얼마나 썼나"를 보여 주는 도구는 찾지 못했습니다** (2026-12-20 기준, 따로 검색하지는 않았고 기존 설계안 0절 조사 범위 안에서의 판단입니다).

## 1. 보여 줄 것 (질문 세 개)

1. **이 항목에 AI별로 얼마나 들었나?** 항목별 비용을 Claude / Codex / Gemini로 나눠서 보여 줍니다. 구현과 리뷰 중 어느 쪽에 더 들었는지도 함께 보여 줍니다.
2. **지금 어느 AI의 한도가 먼저 닿나?** 한도 탭에서 Claude 5시간·주간 추정, Codex 한도 %, Gemini 쿼터를 한 줄에 놓습니다.
3. **협업이 실제로 값을 하나?** 프로젝트별로 "Claude만 쓴 항목"과 "여럿이 나눈 항목"의 점수당 비용, 결정→완료 기간을 비교합니다.

## 2. 데이터 원천 (이 PC에서 2026-12-20 확인)

| AI | 위치 | 형식 | 읽기 난이도 |
|---|---|---|---|
| Claude Code | `~/.claude/projects/**/*.jsonl` | JSONL, 이미 지원 | — |
| Codex CLI | `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` | JSONL. `session_meta`에 `cwd`·`originator`(예: `codex_exec`)가 있고, `event_msg`/`token_count`에 누적·직전 토큰(입력, 캐시 입력, 출력, 추론 출력)과 **`rate_limits.primary.used_percent`**(한도 %)가 있음 | 쉬움 |
| Antigravity CLI (agy) | `~/.gemini/antigravity-cli/conversations/*.db` | SQLite. 토큰 정보는 `gen_metadata` 테이블의 protobuf 덩어리 안에 있고, 공개된 형식이 없음 | 어려움, 깨지기 쉬움 |
| agy 다른 경로 | `agy -p --output-format json` 출력 | 호출마다 토큰 사용량 JSON | 쉬움. 단, 사용자가 출력을 남길 때만 |
| Gemini CLI (공식) | `~/.gemini/tmp/<프로젝트>/chats/*.jsonl` | 확인 안 함 | 미정 |

Codex는 한도 %를 로그에 직접 남깁니다. 그래서 Claude처럼 `/usage`로 보정할 필요가 없습니다.

## 3. 제안 범위 (v0.3)

- **넣는 것**
  1. Codex 로그 읽기. 기존 파서처럼 데이터 원천 모듈 하나로 둡니다 (설계안 11절 7번에서 예고한 구조).
  2. agy는 `scopeburn record -- agy ...`를 둡니다. 감싸 실행하면서 `--output-format json` 결과의 사용량만 `~/.scopeburn/runs-agy.jsonl`에 남기고, 원래 출력은 그대로 넘깁니다. protobuf 파싱은 하지 않습니다.
  3. 저장소 귀속: worktree·복사본에서 돈 Codex 세션을 원래 저장소로 묶습니다. 방법은 `git worktree list`와 `.git` 파일의 `gitdir:` 줄입니다. git이 아닌 복사본은 설정 파일의 경로 대응표(`aliases`)로 처리합니다.
  4. 항목 귀속은 지금 규칙을 그대로 씁니다. `{ID}` 커밋 구간, 그다음 진행 중 항목 시간 비율입니다.
  5. 화면: 비용 탭에 "AI별" 쌓기 기준을 추가하고, 한도 탭에 Codex 한도 % 줄을 넣고, 항목 표에 AI별 비율 막대를 넣습니다.
- **빼는 것**
  - agy SQLite/protobuf 직접 파싱: 형식이 공개되지 않아 업데이트마다 깨질 수 있습니다.
  - Cursor 등 다른 도구.
  - 역할(구현/리뷰)의 자동 판정: 세션 이름·프롬프트를 읽어야 하는데, scopeburn은 대화 내용을 읽지 않는 원칙이 있습니다. 대신 Codex의 `sandbox`(read-only면 리뷰, workspace-write면 구현)로 추정합니다.

## 4. 금액

- Codex·Gemini도 "API로 썼다면 얼마"로 환산합니다. `data/prices.json`에 공급자별 표를 추가하고, 주간 단가 점검({rel.price})도 공급자별로 늘립니다.
- 구독(ChatGPT·AI Pro) 사용자는 금액보다 한도 %가 더 유용합니다. 그래서 한도 탭을 먼저 만듭니다.

## 5. 결정 (2026-12-20)

1. agy는 `record` 감싸기로만 지원한다. SQLite·protobuf는 읽지 않는다.
2. 공식 Gemini CLI는 뺀다. 요청이 오면 다시 본다.
3. Codex·Gemini는 금액으로 환산하지 않는다. 토큰과 한도 %만 보여 준다. 협업 효과 비교(1절 질문 3)는 점수당 토큰으로 한다.

### 결정 전 질문 (기록용)

1. agy를 `record` 감싸기로만 지원해도 되나? 아니면 깨질 위험을 감수하고 SQLite도 읽을까?
2. 공식 Gemini CLI도 대상에 넣을까? 이 PC에는 2026-06의 기록밖에 없습니다.
3. 금액 환산을 Codex·Gemini에도 할까, 한도 %와 토큰만 보여 줄까?

## 6. 크기와 순서

| 단계 | 내용 | 크기 |
|---|---|---|
| {multi.codex} | Codex 로그 파서 + worktree 귀속 + 시험 | ~M |
| {multi.limits} | 한도 탭에 Codex 한도 % | ~S |
| {multi.record} | `scopeburn record -- agy …` | ~S |
| {multi.view} | 비용 탭 AI별 쌓기, 항목별 AI 비율 | ~M |
| ~~{multi.prices}~~ | 뺌 (결정 3) | — |
