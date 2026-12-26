# haedal-herdr

[Herdr](https://github.com/herdrdev/herdr)용 테마 모음입니다. UI 문구는 한국어와 영어가 섞여 있습니다.

![Frosted Mist 레이아웃: 왼쪽에 스페이스 목록, 가운데에 채팅, 오른쪽에 사용량과 파일 패널](preview.png)

<sub>화면의 프로젝트, 대화, 사용량은 예시입니다.</sub>

| 구성 | 대상 | 위치 |
| --- | --- | --- |
| **Frosted Mist** 레이아웃, 테마, mod 5개 | [Herdr 데스크톱 앱](https://github.com/herdrdev/herdr-app) (0.1.21에서 제작) | `herdr-app/` |
| **Obsidian Signal**, **Warm Atelier**, **Adaptive Mist** | 터미널용 `herdr` | `themes/` |

터미널 테마는 `preview.html`을 브라우저로 열어 미리 볼 수 있습니다.

## 필요한 것

- macOS, Python 3.9 이상
- Herdr 데스크톱 앱과 함께 설치되는 `hc` (Frosted Mist)
- [D2Coding Nerd Font](https://github.com/ryanoasis/nerd-fonts): 채팅 화면 글꼴입니다. 다른 글꼴을 쓰려면 `frosted-chat/main.js`의 `CHAT_FONT`를 바꾸세요.
- 선택: Claude Code, Antigravity CLI(`agy`). 채팅 화면과 사용량 패널에 쓰입니다.

## 설치

### Frosted Mist (데스크톱 앱)

같은 이름의 파일이 있으면 덮어쓰지 않습니다.

```bash
cp -Rn herdr-app/ ~/.config/herdr-app/
herdr-app do layout.switch --name frosted-mist
```

`ctrl-shift-l`을 누르면 이전 레이아웃으로 돌아갑니다.

### 터미널 테마

먼저 적용해 보고, 마음에 들면 필요한 부분을 자신의 Herdr 설정에 옮기세요.

```bash
HERDR_CONFIG_PATH="$PWD/themes/obsidian-signal.toml" herdr
```

## 정확한 Claude 사용량 표시 (선택)

기본 상태에서 Claude의 5h/7d 비율은 로컬 토큰 비용으로 계산한 **추정치**이고, 패널에 `추정`이라고 표시됩니다.
Claude Code는 [status line](https://code.claude.com/docs/en/statusline) 명령에 실제 사용률과 컨텍스트 한도를 넘겨줍니다.
`~/.claude/settings.json`의 기존 명령 앞에 아래처럼 연결하면 그 값을 사용합니다.

```json
{
  "statusLine": {
    "type": "command",
    "command": "python3 ~/.config/herdr-app/mods/accounts-pace/usage.py --save-statusline | 기존-명령"
  }
}
```

입력은 그대로 다음 명령에 전달됩니다. 기존 명령이 없다면 `| 기존-명령` 대신 `| jq -r .model.display_name`을 쓰세요.
5h/7d 사용률은 claude.ai 구독 계정에서만 제공됩니다.

| 값 | 우선 사용 | 없을 때 |
| --- | --- | --- |
| 5h/7d 사용률 | status line | 로컬 비용 ÷ 임의의 기준 예산 (추정) |
| 컨텍스트 한도 | status line | 모델별 문서상 기본값 |
| 모델 단가 | Claude Code가 저장한 단가 | 2026-12-26 기준 공식 단가표 |

비용은 API 단가로 환산한 값이며 실제 청구액이 아닙니다.

## 개인정보

이 mod들은 화면을 그리기 위해 다음을 **로컬에서 읽습니다**.

- `~/.claude/`, `~/.gemini/antigravity-cli/`의 대화 기록과 세션 정보
- `~/.claude.json`의 요금제 이름과 모델 단가
- 실행 중인 프로세스와 열려 있는 로컬 포트 (`ps`, `lsof`)

mod가 직접 외부로 보내는 데이터는 없습니다. 다만 Antigravity 사용량은 `agy usage --json`을 실행해 가져오며, 이 명령은 네트워크를 쓸 수 있습니다.
사용량 캐시는 본인만 접근할 수 있는 `~/.cache/herdr-frosted/`에 저장됩니다.

## 테스트

```bash
python3 -B -m unittest discover -s tests
```

## 라이선스

[Apache-2.0](LICENSE). 일부 mod는 Herdr 데스크톱 앱의 코드를 수정한 것입니다. 자세한 내용은 [NOTICE](NOTICE)를 보세요.
Herdr의 공식 프로젝트가 아닙니다.
