# ROADMAP · scopeburn
stage: beta

## v0.1 — 기능 (설계안 1~5단계)
- [x] {s1} 사용 기록 파서, 저장소 귀속 ~L @decided(2026-10-09) @done(2026-10-10)
- [x] {s2} 금액, 5시간·주간 구간, 보정 ~M @decided(2026-10-09) @done(2026-10-10)
- [x] {s3} ROADMAP 파서, 번업, 결정→구현 기간 ~M @decided(2026-10-09) @done(2026-10-10)
- [x] {s4} 항목별 비용, 완료 예상 ~M @decided(2026-10-09) @done(2026-10-10)
- [x] {s5} 대시보드, init, 스킬, 프롬프트 훅 ~L @decided(2026-10-09) @done(2026-10-10)
- [x] {npm} npm 첫 배포 ~S @decided(2026-10-11) @done(2026-10-21)
- [x] {dash2} 대시보드 v2 (사이드바, 탭 4개) ~L @decided(2026-11-08) @done(2026-11-08)

## v0.2 — 배포 마무리 (설계안 7단계 남은 것)
- [x] {rel.mkt} 플러그인 마켓플레이스 파일, 플러그인 훅용 CLI 번들 커밋 ~S @decided(2026-12-20) @start(2026-12-20) @done(2026-12-20)
- [x] {rel.ci} Windows·macOS·Linux CI + npm pack 스모크 시험 ~S @decided(2026-12-20) @start(2026-12-20) @done(2026-12-20)
- [x] {rel.price} 단가 주간 점검, 바뀌면 PR 자동 ~M @decided(2026-12-20) @start(2026-12-20) @done(2026-12-20)
- [x] {rel.readme} README 한국어판, 대시보드 화면 ~S @decided(2026-12-20) @start(2026-12-20) @done(2026-12-20)
- [x] {rel.notes} 태그 배포 때 GitHub Release 노트 자동 ~S @decided(2026-12-20) @start(2026-12-20) @done(2026-12-20)

## v0.2 — 공개 (설계안 8단계)
- [x] {pub.meta} 저장소 topics·설명 정리 ~S @decided(2026-12-20) @done(2026-12-20)
- [ ] {pub.post} 커뮤니티 첫 글 (초안은 Claude, 게시는 직접 한 번) ~S @decided(2026-12-20) @start(2026-12-20)
- [ ] {pub.kpi} 4주 동안 npm 주간 다운로드·별만 보기 ~S @decided(2026-12-20)

## v0.3 — 여러 AI 협업
- [x] {multi} 여러 AI(Codex, Gemini 등) 협업 지원 ~XL @decided(2026-12-20) @done(2026-12-20)
  - [x] {multi.design} 설계안 (무엇을 읽고 무엇을 보여줄지) ~M @decided(2026-12-20) @start(2026-12-20) @done(2026-12-20)
  - [x] {multi.codex} Codex 로그 파서, worktree 세션을 원래 저장소로 ~M @decided(2026-12-20) @start(2026-12-20) @done(2026-12-20)
  - [x] {multi.limits} 한도 탭에 Codex 한도 % ~S @decided(2026-12-20) @start(2026-12-20) @done(2026-12-20)
  - [x] {multi.record} scopeburn record -- agy … ~S @decided(2026-12-20) @start(2026-12-20) @done(2026-12-20)
  - [x] {multi.view} 비용 탭 AI별 보기, 항목별 AI 비율 (토큰 기준) ~M @decided(2026-12-20) @start(2026-12-20) @done(2026-12-20)
  - [-] {multi.agydb} agy SQLite 직접 읽기 ~M @cut(2026-12-20) — 비공개 protobuf 형식, 업데이트마다 깨질 위험
  - [-] {multi.gemini} 공식 Gemini CLI 지원 ~S @cut(2026-12-20) — 시험할 데이터 없음, 요청이 오면 다시
  - [-] {multi.prices} Codex·Gemini 금액 환산 ~S @cut(2026-12-20) — 구독 사용자에겐 한도 %가 유용, 단가표 유지 부담

## 한도 기록
- [x] {sl.config} 상태줄 기록을 config --statusline on|off 로 제어, npx 캐시 대신 고정 경로 ~S @decided(2026-12-20) @start(2026-12-20) @done(2026-12-20)
- [-] {sl.vscache} VS Code용: ~/.claude.json cachedUsageUtilization 읽기 ~S @decided(2026-12-20) @cut(2026-12-20) — 캐시가 94분째 5h 0%·주간 0%인데 화면은 45%·5%, 믿을 수 없음
- [-] {sl.oauth} 로그인 토큰으로 /api/oauth/usage 직접 호출 ~S @decided(2026-12-20) @cut(2026-12-20) — 약관이 제3자의 토큰 수집·중개를 금지, 사용자 동의로 해결 안 됨
- [x] {sl.live} VS Code용 실시간 한도: 동의 후 켜면 프롬프트 때 30분에 한 번 공식 claude -p로 한도 받아 기록 (docs/한도_실시간_설계.md) ~M @decided(2026-12-20) @start(2026-12-20) @done(2026-12-20)
- [x] {lim.units} 로드맵을 한도 단위로: 항목·남은 작업을 주간 한도 %로 환산, 이번 주 남은 한도에 들어가는 항목 표시 ~M @decided(2026-12-20) @start(2026-12-20) @done(2026-12-20)
- [x] {lim.handoff} Claude 한도가 높고 Codex 여유 있으면 다른 AI로 넘기기 알림 ~S @decided(2026-12-20) @start(2026-12-20) @done(2026-12-20)
- [x] {dev.mutate} 뮤테이션 확인 도구 dev/mutate.mjs: 한 줄씩 망가뜨려 시험이 잡는지 확인 ~S @decided(2026-12-20) @start(2026-12-20) @done(2026-12-20)

## 다음에 묶을 것 (리뷰 낮은 심각도, 2026-12-20)
- [ ] {multi.polish} Claude 기록에도 worktree·aliases 적용, bare 저장소 worktree, Codex 세션 키 충돌, usage --provider JSON 반올림 ~S @decided(2026-12-20)
- [ ] {sl.live.race} 실시간 한도 훅: 잠금 안쪽 30분 재검사가 막는 경합(두 프롬프트가 잠금을 차례로 얻는 경우) 시험 추가, 2분 넘은 잠금 정리 경합, 같은 버전 개발 중 고정 사본 미갱신 ~S @decided(2026-12-20)
- [ ] {attr.parent} 상위 폴더(E:\Git_Project)에서 시작한 세션의 지출을 실제 작업한 저장소로 귀속 — 지금은 scopeburn 지출 대부분이 'Git_Project'로 잡혀 항목 비용이 $0.03/pt로 나옴 ~M @decided(2026-12-20)
