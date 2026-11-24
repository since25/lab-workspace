import { audit } from "@/lib/audit";
import { requireUser } from "@/lib/auth";
import { handle, ok, readJson } from "@/lib/http";
import { createSheet, listSheets } from "@/lib/sheets";

export const GET = handle(async () => {
  const user = await requireUser();
  const sheets = await listSheets(user);
  return ok({ items: sheets });
});

export const POST = handle(async (req: Request) => {
  const user = await requireUser();
  const body = await readJson<{ name?: unknown; description?: unknown; visibility?: unknown; columns?: unknown }>(req);
  const sheet = await createSheet(user, {
    name: body.name,
    description: body.description,
    visibility: body.visibility,
    columns: body.columns,
  });
  await audit(user.id, "sheet.create", "sheet", sheet.id, { name: sheet.name, visibility: sheet.visibility, col_count: sheet.columns.length }, req);
  return ok({ item: sheet }, 201);
});
