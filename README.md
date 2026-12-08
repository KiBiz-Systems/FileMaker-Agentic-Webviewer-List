# FileMaker Agentic Webviewer List

**An agent skill that adds a fast, scrolling list of thousands to 100,000+ FileMaker records to
a web viewer — paged, virtualised, and sorted inside FileMaker with indexed finds.**

Give it to Claude (or any agentic coding model) and ask for a big list. The agent builds the
FileMaker scripts, the schema pieces they need and the web viewer front end, and tests them, using
a design measured on 60,000 records: any page of a busy day in about **0.2 s**, anywhere in a month
in **0.4–0.7 s**, every sort checked row-for-row against SQL `ORDER BY … OFFSET`.

By [KiBiz Systems](https://github.com/KiBiz-Systems) · MIT licensed

---

## Contents

- [Why](#why)
- [How it works](#how-it-works)
- [What's in the skill](#whats-in-the-skill)
- [Install](#install)
  - [Claude Code](#claude-code)
  - [Claude.ai and the Claude desktop app](#claudeai-and-the-claude-desktop-app)
  - [Other agents (Codex, Cursor, Gemini CLI, Copilot, …)](#other-agents-codex-cursor-gemini-cli-copilot-)
- [Use](#use)
- [Requirements](#requirements)
- [Limits](#limits)
- [Contributing](#contributing)
- [License](#license)

---

## Why

The usual ways of listing a big FileMaker table all cost time in proportion to the **whole** match:

| Approach | What happens at 60,000 records |
|---|---|
| Sort the found set, send it all to the web viewer | Seconds per sort, megabytes of JSON, a frozen page |
| `ExecuteSQL` with `ORDER BY … OFFSET` | Scans every matching record for each page; on a hosted file it downloads them first |
| Native list view or portal | Fine for browsing, but sorting a big found set still stalls, and it isn't a web front end |

This skill does none of that. Each request touches one small window of records, so a page costs
about the same whether the table has 1,000 records or 100,000.

## How it works

```
 Web viewer (React)                                   FileMaker (read-only scripts)
 ┌────────────────────────────────────┐               ┌──────────────────────────────────────────────┐
 │ VirtualList                        │   page 7,     │ List Records (entry point)                   │
 │  scroll height = total × row height│   sort, filter│  ├─ off-screen window, 8 s deadline          │
 │  only on-screen rows in the DOM    │ ────────────▶ │  ├─ Count Records → total (indexed find)      │
 │  asks for pages when scrolling     │               │  └─ Read Page                                │
 │  settles (~70 ms), + the next page │               │      ├─ Bisect Range: counting finds narrow  │
 │  placeholders until a page arrives │ ◀──────────── │      │   the sort value to ≤ 300 records      │
 │ usePagedList: cache per filter +   │  { total,     │      ├─ sort only that window                │
 │  sort + page size + page number    │    rows, ms } │      └─ Read Rows → 10–50 rows of JSON       │
 └────────────────────────────────────┘               └──────────────────────────────────────────────┘
```

1. **Draw only what is on screen.** The scroll bar is honest (sized for the whole list), but only
   the visible rows and a few spares exist in the page.
2. **Fetch small pages.** FileMaker returns one page of 10–50 rows plus the total. Page size follows
   the screen (about 1.25 screens).
3. **Find, don't sort.** To serve "rows 3,000–3,025 by amount, highest first", FileMaker bisects on
   the amount with finds that only *count* (each step halves the range), until a range of values
   holds those rows and at most ~300 records. It sorts just that window and reads the rows.
   Text columns sort through a stored, indexed base-37 key of their first 8 letters, because
   FileMaker text range finds match word by word. Columns with a few fixed values (status, type)
   are read group by group.

Every loop in the scripts is guarded (step limit, deadline, "the range must shrink" check), and
the scripts never touch the user's own window, found set or record.

## What's in the skill

```
filemaker-virtual-list/
├── SKILL.md                      the workflow the agent follows, and the rules learned building it
├── references/
│   ├── filemaker-scripts.md      step-by-step templates for the five FileMaker scripts
│   ├── sort-columns.md           sort methods, the base-37 sort key, bounds, empties, date pitfalls
│   ├── web-viewer.md             paging, cache keys, the settle rule, bridges, other frameworks
│   └── testing.md                test order, SQL comparison, timings to expect, sample data
└── assets/
    ├── virtual-list.tsx          React + TanStack Query + TanStack Virtual implementation
    └── fm-bridge.ts              a small async page ↔ FileMaker bridge, if your app has none
```

The agent reads `SKILL.md` when the skill triggers, and opens a reference only when it reaches that
part of the job.

## Install

The skill is the `filemaker-virtual-list` folder. A packaged copy,
`filemaker-virtual-list.skill` (a zip of that folder), is attached to each
[release](https://github.com/KiBiz-Systems/FileMaker-Agentic-Webviewer-List/releases/latest).

### Claude Code

**For all your projects** (personal skills folder):

```bash
git clone https://github.com/KiBiz-Systems/FileMaker-Agentic-Webviewer-List.git
mkdir -p ~/.claude/skills
cp -R FileMaker-Agentic-Webviewer-List/filemaker-virtual-list ~/.claude/skills/
```

**For one project only** (shared with everyone who clones that project), run in the project's root:

```bash
git clone https://github.com/KiBiz-Systems/FileMaker-Agentic-Webviewer-List.git /tmp/fm-list-skill
mkdir -p .claude/skills
cp -R /tmp/fm-list-skill/filemaker-virtual-list .claude/skills/
```

Start a new Claude Code session afterwards. Claude Code finds skills in `~/.claude/skills/` and in
the project's `.claude/skills/`, and loads this one when a task matches its description. To check
that it's there, ask Claude: *"Which skills do you have for FileMaker lists?"*

To update later, pull the repository again and copy the folder over the old one.

### Claude.ai and the Claude desktop app

1. Download `filemaker-virtual-list.skill` from the
   [latest release](https://github.com/KiBiz-Systems/FileMaker-Agentic-Webviewer-List/releases/latest).
2. In Claude, open **Settings → Capabilities → Skills** and choose **Upload skill**, then pick the
   file. (On Team and Enterprise plans an owner may need to allow skills first; the menu names can
   move between app versions.)
3. Make sure the skill is switched on, then start a new chat.

### Other agents (Codex, Cursor, Gemini CLI, Copilot, …)

The skill is plain Markdown and TypeScript, so any coding agent can use it:

1. Copy the folder into your repository, e.g. `skills/filemaker-virtual-list/`.
2. Point your agent at it from its instructions file — `AGENTS.md` (Codex and others),
   `.cursor/rules/*.mdc` (Cursor), `GEMINI.md` (Gemini CLI) or
   `.github/copilot-instructions.md` (Copilot):

   ```markdown
   ## FileMaker lists
   When building, speeding up or adding sorting to a list of FileMaker records in a web viewer,
   read `skills/filemaker-virtual-list/SKILL.md` first and follow it. Open the files in its
   `references/` folder when SKILL.md says to.
   ```

Agents that support the open Agent Skills format can also load the folder directly from their own
skills directory; see your agent's documentation for where that is.

## Use

Ask in your own words. For example:

- *"Our Invoices web viewer takes eight seconds to open since we passed 40,000 invoices. Make it
  fast, newest first, and let people sort by customer and amount."*
- *"Add an Activity Log screen to the web viewer: 200k rows, filter by user and date, infinite
  scroll."*
- *"Our React web viewer lists contacts with ExecuteSQL and OFFSET and it's getting slow. Can you
  switch it to the virtual list approach?"*
- *"Build a paged customer list with a search box and status chips in our FileMaker web viewer."*

The agent will typically:

1. Ask (or work out) the table, the base filter, the search fields, the sortable columns, the row
   fields, your front end and how your page talks to FileMaker.
2. Add the schema pieces: indexes on filter fields, a stored sort-key field per text column, the
   value lists for bounds and groups, and a blank `dev_<Table>` layout.
3. Write the five scripts (`List Records`, `Count Records`, `Bisect Range`, `Read Page`,
   `Read Rows`), either through a tool that writes FileMaker scripts (Claris ADK's `filemaker`
   CLI, an MCP server) or as script text for you to enter in Script Workspace.
4. Add the web side from `assets/virtual-list.tsx`, wired to your bridge or to `fm-bridge.ts`.
5. Test smallest first, compare each sort with SQL once, and report the timings.

## Requirements

- **FileMaker Pro / Server / Cloud 19 or later** (`FileMaker.PerformScriptWithOption`,
  `Perform JavaScript in Web Viewer`, `JSONSetElement`, `While`). Developed and measured on current
  versions.
- A **web viewer front end**. The bundled code is React 18+ with `@tanstack/react-query` 5 and
  `@tanstack/react-virtual` 3; `references/web-viewer.md` explains how to do the same in Vue,
  Svelte, Solid or plain JavaScript.
- [Full Access] in a **development copy** of the file to add fields, value lists, a layout and scripts.
- Optional: a tool that lets your agent write FileMaker schema and scripts directly. Without one,
  the agent hands you the script text to paste in.

## Limits

- Text sorts order by the first 8 letters/digits; names identical that far are ordered by their full
  text inside the window, so a page boundary can differ slightly from FileMaker's own sort.
- Each page repeats the base count (~0.2 s at 60k records).
- Sums over the whole match (totals rows) are a separate problem: use summary records, not this engine.
- Other users' edits show up when a page is refetched (pages stay fresh ~30 s, or when your app
  tells the list that records changed).
- The `Perform Script on Server` variant of the entry script follows the same logic but should be
  measured on your own server.

## Contributing

Issues and pull requests are welcome, especially:

- measurements on FileMaker Server and Cloud,
- versions of the front end for other frameworks,
- improvements to the scripts' templates or another sort method.

Please keep the skill generic: no solution-specific names, and every new loop guarded.

## License

[MIT](LICENSE) © 2026 KiBiz Systems
