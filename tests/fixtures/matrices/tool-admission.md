# Tool Admission

How does `BrowserToolset` decide whether to admit or skip an adopted page tool across reserved names, journey mode, manager ownership, name pattern, parameter schema, and debugging annotations?

## Reading

- Each row evaluates a candidate page tool registration across its six independent admission axes (`reserved`, `journeys`, `held`, `pattern`, `schema`, `debugging`).
- Blank condition cells impose no restriction on that axis; `|` matches any listed scalar value.
- Precedence is checked in fixed order: `reserved` -> `held` -> `pattern` -> `schema` -> `debugging` -> `admit`.
- Every `journey` tool name (`record`, `save`, `journeys`, `edit`, `replay`) satisfies `BROWSER_TOOL_NAME_PATTERN`, so `pattern: false` applies only to `reserved: open` names.
- `holds` rows describe implemented behavior verified against `'ruled'` and `'today'`.

## Axes

| column    | part      | from                                                                                                                          |
| --------- | --------- | ----------------------------------------------------------------------------------------------------------------------------- |
| reserved  | condition | Name membership in reserved sets (`core`, `journey`, `open`)                                                                  |
| journeys  | condition | Whether journey tools are attached to the toolset (`true`, `false`)                                                           |
| held      | condition | Whether an external tool of the same name is already held in the manager (`true`, `false`)                                    |
| pattern   | condition | Whether the name matches `BROWSER_TOOL_NAME_PATTERN` (`true`, `false`)                                                        |
| schema    | condition | Whether `deriveBrowserToolSchema` admits the tool's parameter schema (`true`, `false`)                                        |
| debugging | condition | Whether the selected registration carries `debugging: true` (`true`, `false`)                                                 |
| decision  | outcome   | Whether `BrowserToolset` admits the tool or skips it (`admit`, `skip`)                                                        |
| reason    | outcome   | Skip reason emitted on `skip`, or `admitted` when admitted (`reserved`, `held`, `pattern`, `schema`, `debugging`, `admitted`) |

## Rules

| id                | reserved | journeys | held  | pattern | schema | debugging | decision | reason    | why                                                                                                         | state | today |
| ----------------- | -------- | -------- | ----- | ------- | ------ | --------- | -------- | --------- | ----------------------------------------------------------------------------------------------------------- | ----- | ----- |
| tool-admission-1  | core     |          |       |         |        |           | skip     | reserved  | A name reserved by core tools or unresolved is always skipped as reserved before any other check.           | holds |       |
| tool-admission-2  | journey  | true     |       |         |        |           | skip     | reserved  | When journeys are attached, journey tool names are reserved and skipped as reserved first.                  | holds |       |
| tool-admission-3  | open     |          | true  |         |        |           | skip     | held      | An unreserved name already held by an external tool in the manager is skipped as held.                      | holds |       |
| tool-admission-4  | journey  | false    | true  |         |        |           | skip     | held      | Without journeys attached, a journey-named external tool already in the manager is skipped as held.         | holds |       |
| tool-admission-5  | open     |          | false | false   |        |           | skip     | pattern   | An unreserved, unheld name failing BROWSER_TOOL_NAME_PATTERN is skipped as pattern.                         | holds |       |
| tool-admission-6  | open     |          | false | true    | false  |           | skip     | schema    | A valid unheld name whose schema declares purpose optional or unsupported shape is skipped as schema.       | holds |       |
| tool-admission-7  | journey  | false    | false | true    | false  |           | skip     | schema    | Without journeys attached, a valid unheld journey-named candidate with invalid schema is skipped as schema. | holds |       |
| tool-admission-8  | open     |          | false | true    | true   | true      | skip     | debugging | A valid unheld name with valid schema marked debugging is skipped as debugging.                             | holds |       |
| tool-admission-9  | journey  | false    | false | true    | true   | true      | skip     | debugging | Without journeys attached, a debugging candidate under a journey name is skipped as debugging.              | holds |       |
| tool-admission-10 | open     |          | false | true    | true   | false     | admit    | admitted  | A valid unheld non-debugging tool under an unreserved name is admitted.                                     | holds |       |
| tool-admission-11 | journey  | false    | false | true    | true   | false     | admit    | admitted  | Without journeys attached, a valid non-debugging tool under a journey name is admitted.                     | holds |       |
