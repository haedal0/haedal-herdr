# haedal-herdr

[Herdr](https://github.com/herdrdev/herdr)용 테마 모음입니다. UI 문구는 한국어와 영어가 섞여 있습니다.

![Frosted Mist 레이아웃: 왼쪽에 스페이스 목록, 가운데에 채팅, 오른쪽에 사용량과 파일 패널](preview.png)

<sub>화면의 프로젝트, 대화, 사용량은 예시입니다.</sub>

| 구성 | 대상 | 위치 |
| --- | --- | --- |
| **Frosted Mist** 레이아웃, 테마, mod 6개 | [Herdr 데스크톱 앱](https://github.com/herdrdev/herdr-app) (0.1.21에서 제작) | `herdr-app/` |
| **Obsidian Signal**, **Warm Atelier**, **Adaptive Mist** | 터미널용 `herdr` | `themes/` |

터미널 테마는 `preview.html`을 브라우저로 열어 미리 볼 수 있습니다.

## 필요한 것

- macOS, Python 3.9 이상
- Herdr 데스크톱 앱과 함께 설치되는 `hc` (Frosted Mist)
- [D2Coding Nerd Font](https://github.com/ryanoasis/nerd-fonts): 채팅 화면 글꼴입니다. 다른 글꼴을 쓰려면 `frosted-chat/ui.js`의 `CHAT_FONT`를 바꾸세요.
- 선택: Claude Code, Antigravity CLI(`agy`). 채팅 화면과 사용량 패널에 쓰입니다.

## 설치

### Frosted Mist (데스크톱 앱)

같은 이름의 파일이 있으면 덮어쓰지 않습니다.

```bash
cp -Rn herdr-app/ ~/.config/herdr-app/
herdr-app do layout.switch --name frosted-mist
```

**업데이트**할 때는 저장소를 새로 받은 뒤 `-n` 없이 복사합니다. 이 테마의 파일은 **새 버전으로 덮어쓰므로**, 직접 고친 내용이 있으면 먼저 백업하세요.

```bash
git pull
cp -R herdr-app/ ~/.config/herdr-app/
```

`ctrl-shift-l`을 누르면 이전 레이아웃으로 돌아갑니다.

가운데 화면은 위쪽 버튼으로 바꿉니다.

- **Flow**: 선택한 스페이스의 에이전트를 물줄기로 그려 과거, 지금, 미래를 한 화면에 보여줍니다. 왼쪽에는 끝난 요청과 TODO, 가운데에는 지금 하는 일이나 답을 기다리는 질문(쉬고 있으면 마지막 일의 결론), 오른쪽에는 남은 TODO와 내가 놓은 일이 있습니다. 가운데 카드를 누르면 그 창의 Chat으로 이동하고, 점이나 TODO를 누르면 자세한 내용이 펼쳐집니다. 에이전트가 다른 에이전트에게 일을 맡기면 카드 뒤에 겹친 카드로 보이고, 누르면 모두 펼쳐집니다. `/loop`로 돌리는 일은 `↻` 고리로 모아 지금까지 돈 횟수와 다음 바퀴까지 남은 시간을 보여주고, 누르면 바퀴별 결과가 펼쳐집니다. 물줄기 끝의 `+`를 누르고 아래에 적으면 다음 일로 놓이며, 앞의 일이 끝난 뒤에 전달됩니다.
- **Chat**: 선택한 창의 대화
- **PTY**: 터미널 원본 화면

#### 제한 사항

- Claude Code 창의 제목은 Claude Code가 만든 세션 제목입니다. `CLAUDE_CODE_DISABLE_TERMINAL_TITLE`이 켜져 있으면 제목이 만들어지지 않아 `Claude Code`로 표시됩니다. `/rename`으로 직접 붙인 이름은 그대로 나옵니다.
- 원격(SSH) 터미널은 채팅 화면에 대화 기록이 나오지 않습니다. 메시지는 보낼 수 있고, 답변은 PTY 화면에서 확인합니다.
- Flow의 `여기서 끝난 세션들`에는 이 컴퓨터에서 직접 실행한 Claude Code 세션만 최근 10개까지 나옵니다. 원격(SSH) 창은 이름과 상태만 표시됩니다.
- 대기 중인 메시지는 에이전트가 실행 중일 때만 전송됩니다. 에이전트가 종료되면 보류되고, 터미널이 닫히면 따로 모아 보여줍니다.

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
node --test tests/*.mjs   # Node.js 22.15 이상
```

## 라이선스

[Apache-2.0](LICENSE). 일부 mod는 Herdr 데스크톱 앱의 코드를 수정한 것입니다. 자세한 내용은 [NOTICE](NOTICE)를 보세요.
Herdr의 공식 프로젝트가 아닙니다.
