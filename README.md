# Grid Dashboard

> 여러 웹페이지를 자유 격자에 띄우고 칸마다 따로 자동 새로고침하는 데스크톱 대시보드 — 모니터에 켜 두고 수시로 보는 관제 화면.
> macOS · Windows · Linux 데스크톱 앱 (Electron).

Put the web pages you watch all day into one free-form grid and let each one refresh on its own schedule. Korean UI — see [English](#english) below.

MIT · Maintained by MintSoft

![Grid Dashboard 데모 — 칸마다 자동 새로고침, 빈 칸 끌어 합치기, 경계선으로 비율 조절, 제목줄 숨기기, 한 칸 크게 보기](docs/media/demo.gif)

▶ [고화질 영상 (MP4, 36초)](docs/media/demo.mp4) · 영상 속 사이트는 이 저장소의 데모 페이지입니다 (`npm run demo:record` 로 다시 찍을 수 있습니다).

## 할 수 있는 것

- **자유 격자** — 행·열을 1~10 까지 바꾸고, 칸 사이 경계선을 끌어 비율을 맞춥니다. 경계선을 더블클릭하거나 '비율 초기화'를 누르면 다시 균등해집니다.
- **칸 합치기** — 편집 모드에서 빈 칸을 끌어 여러 칸을 고르면 그 크기의 패널이 생깁니다. 패널은 끌어서 옮기고, 오른쪽 아래 모서리를 끌어 크기를 바꿉니다.
- **칸마다 자동 새로고침** — 끄기 · 10초 · 30초 · 1분 · 5분 · 10분 · 30분 · 1시간, 또는 직접 입력(5초 ~ 24시간). 제목줄의 링이 다음 새로고침까지 남은 시간을 보여 줍니다. 창을 최소화했거나 네트워크가 끊겼을 때, 그 칸을 조작하는 동안(30초)은 새로고침을 미룹니다.
- **제목·주소·배율** — 패널마다 제목을 자유롭게 짓고, 배율을 25 ~ 300% 로 맞춥니다. 주소는 비워 두고 자리만 잡아 둔 뒤 나중에 넣어도 됩니다.
- **제목줄 숨기기** (`Ctrl+Shift+H`) — 화면을 사이트 내용으로 꽉 채웁니다. 칸 위에는 남은 시간을 보여 주는 얇은 선만 남고(오류면 빨강), 선에 마우스를 올리면 제목줄이 나타납니다.
- **시스템 상태 칸** — 웹페이지 대신 이 컴퓨터의 CPU(코어별 막대) · 메모리 · 네트워크 · 디스크 · 프로세스 상위 목록 · GPU · 온도를 btop 처럼 항목마다 테두리 상자와 최근 60초 그래프로 보여 주는 칸을 둡니다. 항목은 칸마다 고르고, 상자 배치는 칸 크기에 맞춰 바뀌며 칸이 작으면 숫자와 막대만 남깁니다. 운영체제가 알려 주지 않는 항목(예: Windows 의 온도)은 0 대신 '이 컴퓨터에서는 읽을 수 없음'으로 표시합니다.
- **한 칸 크게 보기** — 제목줄의 ⤢ 나 제목줄 더블클릭으로 한 칸을 창 전체로 키우고 `Esc` 로 돌아옵니다.
- **로그인 유지** — 사이트 로그인 쿠키를 앱을 다시 켜도 유지합니다. 브라우저를 닫으면 사라지는 세션 쿠키까지 유지할지 툴바에서 고릅니다.
- **사내 서버** — HTTP 인증(Basic · Digest · NTLM, 프록시 포함) 창을 띄우고, 원하면 OS 암호화 저장소로 암호화해 기억합니다. 자체 서명 인증서는 경고 화면에서 그 사이트만 신뢰하고, '인증서 관리'에서 해제합니다.
- **오류 표시** — 연결 실패나 404 · 500 같은 HTTP 오류를 칸에 표시하고 잠시 뒤 다시 시도합니다. 사이트 안에서 이동했으면 ⌂ 로 처음 주소로 돌아갑니다.
- **내보내기 · 가져오기** — 배치(대시보드 제목 · 격자 · 패널)를 JSON 파일로 옮깁니다. 가져와도 이 컴퓨터의 설정은 그대로입니다.
- **링크와 팝업** — 눌러서 새 탭으로 여는 링크는 기본 브라우저로 열고, 로그인 팝업(OAuth 등)은 로그인이 이어지도록 같은 세션의 앱 창으로 엽니다. 누르지 않았는데 저절로 뜨는 창은 막습니다.

## 설치

[최신 릴리스](https://github.com/mintsoft-opensource/grid-dashboard/releases/latest)에서 내려받습니다.

| OS | 파일 |
| --- | --- |
| Windows | `Grid.Dashboard.Setup.<버전>.exe` (설치형) · `Grid.Dashboard.<버전>.exe` (설치 없이 바로 실행) |
| macOS | `Grid.Dashboard-<버전>-arm64.dmg` (Apple 실리콘) · `Grid.Dashboard-<버전>.dmg` (Intel) |
| Linux | `Grid.Dashboard-<버전>.AppImage` · `grid-dashboard_<버전>_amd64.deb` |

코드 서명을 하지 않은 앱이라 처음 실행할 때 경고가 뜹니다.

- **Windows** — "Windows의 PC 보호" 창에서 **추가 정보 → 실행**.
- **macOS** — 앱을 **응용 프로그램** 폴더로 옮긴 뒤 열고, 막히면 **시스템 설정 → 개인정보 보호 및 보안 → 그래도 열기**. 또는 터미널에서 `xattr -dr com.apple.quarantine "/Applications/Grid Dashboard.app"`.
- **Linux** — AppImage 는 `chmod +x Grid.Dashboard-*.AppImage` 후 실행, deb 는 `sudo apt install ./grid-dashboard_*_amd64.deb`.

## 사용법

1. 처음 켜면 **편집 모드**입니다. 툴바에서 대시보드 제목과 행 · 열 수를 정합니다.
2. 빈 칸을 눌러 패널을 추가합니다(제목 · 주소 · 새로고침 주기 · 배율). 맨 위에서 **시스템 상태**를 고르면 주소 대신 보여 줄 항목을 고릅니다. 여러 칸짜리는 빈 칸을 끌어서 고릅니다.
3. 패널을 끌어 옮기고, 모서리로 크기를, 경계선으로 비율을 맞춥니다. 패널을 누르면 설정, ✕ 로 지우면 알림의 '되돌리기'로 복구할 수 있습니다.
4. **완료**(또는 `Ctrl+E`)로 **보기 모드**. 제목줄의 ⟳ 지금 새로고침 · ⚙ 주소 · 주기 바꾸기 · ⤢ 크게 보기.
5. 보기 모드에서 마우스를 화면 맨 위에 대면 '편집'과 '제목줄 숨기기/보이기' 버튼이 내려옵니다.

### 단축키

macOS 에서는 `Ctrl` 대신 `⌘`.

| 키 | 동작 |
| --- | --- |
| `Ctrl+E` | 편집 모드 ↔ 보기 모드 |
| `Ctrl+Shift+H` | 제목줄 숨기기 / 보이기 |
| `Ctrl+Shift+R` | 모든 칸 지금 새로고침 |
| `Esc` | 크게 본 칸 되돌리기 |

전체 화면은 **보기 → 전체 화면**.

## 데이터 위치

| OS | 폴더 |
| --- | --- |
| Windows | `%APPDATA%\Grid Dashboard` |
| macOS | `~/Library/Application Support/Grid Dashboard` |
| Linux | `~/.config/Grid Dashboard` |

`dashboard.json`(배치) · `window-state.json`(창 위치) · `credentials.json`(기억한 HTTP 인증, 비밀번호는 암호화) · `trusted-certs.json`(신뢰한 인증서) · `converted-cookies.json`(유지하는 세션 쿠키).

## 개발

Node.js 22.12 이상.

```bash
npm install
npm start                 # 개발 실행
npm test                  # 단위 테스트
npm run test:e2e          # E2E (실제 앱 창을 띄움)
npm run test:e2e:review   # 회귀 E2E
npm run dist              # 이 OS 용 설치 파일 → dist/
npm run demo:record       # README 데모 영상 다시 찍기 (ffmpeg 필요) → docs/media/
```

`v*` 태그를 올리면 GitHub Actions 가 Windows · macOS · Linux 에서 빌드해 릴리스에 올립니다.

## 라이선스

[MIT](LICENSE)

---

## English

**Grid Dashboard** is a desktop app (macOS · Windows · Linux) for a monitor you leave on: put any web pages into a free-form grid and refresh each one on its own schedule. The UI is in Korean.

- **Free grid** — 1 to 10 rows and columns; drag the dividers to set ratios (double-click to even them out).
- **Merge cells** — in edit mode, drag across empty cells to create one panel spanning them; drag panels to move, drag the corner to resize.
- **Per-panel auto refresh** — off, 10 s … 1 h, or a custom 5 s – 24 h. A ring in the title bar shows the time left. Refresh waits while the window is minimized, while offline, and for 30 s after you interact with a panel.
- **Title, URL, zoom** per panel (25 – 300%). The URL can be left empty and filled in later.
- **Hide title bars** (`Ctrl+Shift+H`) — a thin line shows the time left (red on error); hover it to bring the title bar back.
- **System status panel** — instead of a web page, show this computer's CPU (per-core bars), memory, network, disks, top processes, GPU and temperature in btop-style boxes with 60-second graphs. Pick the items per panel; the boxes rearrange to fit the panel, and small panels keep just the numbers and bars. Items the OS does not report (e.g. temperature on Windows) say so instead of showing 0.
- **Maximize** one panel with ⤢ or a double-click on its title bar, `Esc` to return.
- **Stay signed in** — cookies survive restarts, optionally including session cookies.
- **Intranet friendly** — HTTP auth prompts (Basic, Digest, NTLM, proxy) with optional encrypted storage; trust a self-signed certificate per site.
- **Errors** (connection failures, HTTP 404/500 …) are shown in the panel and retried.
- **Export / import** the layout as JSON.

**Install:** download from [Releases](https://github.com/mintsoft-opensource/grid-dashboard/releases/latest) — Windows installer or portable `.exe`, macOS `.dmg` (Apple silicon / Intel), Linux `.AppImage` / `.deb`. The builds are not code-signed: on Windows choose *More info → Run anyway*; on macOS use *System Settings → Privacy & Security → Open Anyway* (or `xattr -dr com.apple.quarantine "/Applications/Grid Dashboard.app"`).

**Shortcuts** (`⌘` on macOS): `Ctrl+E` edit/view mode · `Ctrl+Shift+H` hide/show title bars · `Ctrl+Shift+R` refresh all · `Esc` restore a maximized panel.

**Develop:** Node.js 22.12+, `npm install`, `npm start`, `npm test`, `npm run dist`. The demo video is recorded with `npm run demo:record` (needs ffmpeg) from local demo pages.

License: [MIT](LICENSE).
