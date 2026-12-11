#!/usr/bin/env node
// Хук циклу frontend → tester → frontend → tester.
//
// Режими (аргумент):
//   subagent-stop — подія SubagentStop: якщо завершився tester, читаємо його вердикт
//                   (останній рядок "TESTER_VERDICT: PASS|FAIL") і пишемо стан у файл.
//   stop          — подія Stop головного агента: якщо останній вердикт FAIL і ще не
//                   оброблений — блокуємо завершення ходу й кажемо передати фідбек frontend
//                   і перезапустити tester. Не більше MAX_ROUNDS кіл.
//
// Хук ніколи не падає з ненульовим кодом: будь-яка помилка → тихий вихід (цикл просто не
// примусовий, а агенти працюють як звичайно).

import fs from "node:fs";
import path from "node:path";

const MAX_ROUNDS = 3;
const STALE_MS = 3 * 60 * 60 * 1000; // стан старший за 3 год ігноруємо
const VERDICT_RE = /TESTER_VERDICT:\s*(PASS|FAIL)/g;

const projectDir = process.env.CLAUDE_PROJECT_DIR || process.cwd();
const stateFile = path.join(projectDir, ".claude", "state", "tester-loop.json");

function readStdin() {
  try {
    return JSON.parse(fs.readFileSync(0, "utf8") || "{}");
  } catch {
    return {};
  }
}

function readState() {
  try {
    const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    if (Date.now() - (state.updatedAt || 0) > STALE_MS) return null;
    return state;
  } catch {
    return null;
  }
}

function writeState(state) {
  fs.mkdirSync(path.dirname(stateFile), { recursive: true });
  fs.writeFileSync(stateFile, JSON.stringify({ ...state, updatedAt: Date.now() }, null, 2));
}

// Текст повідомлення асистента: текстові блоки + рядкові поля input викликів інструментів.
// Сабагент може віддати фінальний звіт не текстом, а викликом інструмента (SubagentHandback),
// тож вердикт треба шукати і в input.
function entryText(content) {
  if (!Array.isArray(content)) return String(content || "");
  return content
    .map((c) => {
      if (c.type === "text") return c.text || "";
      if (c.type === "tool_use" && c.input && typeof c.input === "object") {
        return Object.values(c.input).filter((v) => typeof v === "string").join("\n");
      }
      return "";
    })
    .join("\n");
}

// Останній текст сабагента, що містить вердикт: спершу поле вводу хука, далі транскрипт
// (JSONL) з кінця. Якщо вердикту немає ніде — порожній рядок.
function lastSubagentText(input) {
  const hasVerdict = (text) => /TESTER_VERDICT:\s*(PASS|FAIL)/.test(text);
  if (typeof input.last_assistant_message === "string" && hasVerdict(input.last_assistant_message)) {
    return input.last_assistant_message;
  }
  const transcript = input.agent_transcript_path || input.transcript_path;
  if (!transcript || !fs.existsSync(transcript)) return "";
  const lines = fs.readFileSync(transcript, "utf8").trim().split("\n").reverse();
  for (const line of lines) {
    try {
      const entry = JSON.parse(line);
      if (entry.type !== "assistant") continue;
      const text = entryText(entry.message?.content);
      if (hasVerdict(text)) return text;
    } catch {
      // пошкоджений рядок — пропускаємо
    }
  }
  return "";
}

function onSubagentStop(input) {
  // Якщо тип агента відомий і це не tester — нічого не робимо.
  if (input.agent_type && input.agent_type !== "tester") return;
  const text = lastSubagentText(input);
  const matches = [...text.matchAll(VERDICT_RE)];
  if (!matches.length) return; // це не звіт тестера
  const verdict = matches[matches.length - 1][1];
  const prev = readState() || { rounds: 0 };

  if (verdict === "PASS") {
    // цикл завершено успішно — лічильник кіл скидаємо для наступної задачі
    writeState({ verdict, rounds: 0, handled: true });
    return;
  }
  writeState({ verdict, rounds: (prev.rounds || 0) + 1, handled: false });
}

function onStop(input) {
  if (input.stop_hook_active) return; // уже продовжували через цей хук — не зациклюємось
  const state = readState();
  if (!state || state.verdict !== "FAIL" || state.handled) return;

  const limitReached = state.rounds >= MAX_ROUNDS;
  // після ліміту скидаємо лічильник, щоб наступна задача починала з нуля
  writeState({ ...state, rounds: limitReached ? 0 : state.rounds, handled: true });

  if (limitReached) {
    process.stdout.write(
      JSON.stringify({
        decision: "block",
        reason:
          `Тестер повернув FAIL уже ${state.rounds} рази поспіль (ліміт ${MAX_ROUNDS}). ` +
          "Більше не перезапускай цикл: коротко звітуй користувачу, які пункти лишились " +
          "невиправленими і чому, та запитай, як діяти далі.",
      })
    );
    return;
  }

  process.stdout.write(
    JSON.stringify({
      decision: "block",
      reason:
        `Тестер повернув TESTER_VERDICT: FAIL (коло ${state.rounds} з ${MAX_ROUNDS}). ` +
        "1) Передай агенту frontend розділ «На виправлення» зі звіту тестера дослівно — " +
        "через SendMessage тому самому агенту frontend, якщо він доступний, інакше новим " +
        "агентом frontend з повним контекстом задачі. 2) Дочекайся його звіту. " +
        "3) Запусти агента tester заново (новим запуском, без звіту frontend як доказу) — " +
        "передай йому попередній список пунктів, щоб він перевірив кожен. " +
        "Фінальний результат користувачу — лише після вердикту PASS або вичерпання ліміту.",
    })
  );
}

try {
  const mode = process.argv[2];
  const input = readStdin();
  if (mode === "subagent-stop") onSubagentStop(input);
  else if (mode === "stop") onStop(input);
} catch {
  // хук не повинен ламати сесію
}
process.exit(0);
