import { describe, expect, it } from "vitest";
import { getTableConfig } from "drizzle-orm/pg-core";
import {
  mobileSecretaryDev, mobileSecretaryState, talkhintProjectModels, talkhintProjectModelHistory,
  chatLabRuns, chatLabTurns, chatLabEvaluations, chatLabReviews, chatLabCharges,
} from "../../shared/schema";

const columns = (table: Parameters<typeof getTableConfig>[0]) =>
  getTableConfig(table).columns.map(c => ({
    name: c.name, type: c.getSQLType(), notNull: c.notNull, primary: c.primary,
  }));

describe("Publish preserves independent runtime tables", () => {
  it("declares the chat lab owner identity before its four composite foreign keys", () => {
    const runs = getTableConfig(chatLabRuns);
    const identity = runs.uniqueConstraints.find(c => c.name === "chat_lab_runs_owner_id");
    expect(identity?.columns.map(c => c.name)).toEqual(["owner_id", "id"]);
    expect(runs.indexes.some(i => i.config.name === "chat_lab_runs_owner_id")).toBe(false);
    for (const table of [chatLabTurns, chatLabEvaluations, chatLabReviews, chatLabCharges]) {
      const child = getTableConfig(table);
      const fk = child.foreignKeys.find(f => f.getName() === `${child.name}_owner_id_run_id_fkey`)!;
      expect(fk).toBeDefined();
      expect(fk.reference().foreignTable).toBe(chatLabRuns);
      expect(fk.reference().columns.map(c => c.name)).toEqual(["owner_id", "run_id"]);
      expect(fk.reference().foreignColumns.map(c => c.name)).toEqual(["owner_id", "id"]);
    }
  });
  it("declares both mobile tables with the existing production contract", () => {
    expect(getTableConfig(mobileSecretaryState).name).toBe("mobile_secretary_state");
    expect(getTableConfig(mobileSecretaryDev).name).toBe("mobile_secretary_dev");
    const expected = [
      { name: "id", type: "text", notNull: true, primary: true },
      { name: "owner", type: "text", notNull: true, primary: false },
      { name: "kind", type: "text", notNull: true, primary: false },
      { name: "payload", type: "jsonb", notNull: true, primary: false },
      { name: "expires", type: "timestamp with time zone", notNull: true, primary: false },
    ];
    expect(columns(mobileSecretaryState)).toEqual(expected);
    expect(columns(mobileSecretaryDev)).toEqual(expected);
    expect(mobileSecretaryState.id).not.toBe(mobileSecretaryDev.id);
  });

  it("keeps the project model separate with its original owner primary key and state", () => {
    expect(getTableConfig(talkhintProjectModels).name).toBe("talkhint_project_models");
    expect(columns(talkhintProjectModels)).toEqual([
      { name: "owner_key", type: "text", notNull: true, primary: true },
      { name: "revision", type: "integer", notNull: true, primary: false },
      { name: "state", type: "jsonb", notNull: true, primary: false },
      { name: "updated_at", type: "timestamp with time zone", notNull: true, primary: false },
    ]);
    const config = getTableConfig(talkhintProjectModels);
    expect(config.columns.find(c => c.name === "updated_at")?.hasDefault).toBe(true);
    expect(config.foreignKeys).toHaveLength(0);
    expect(getTableConfig(mobileSecretaryState).columns.every(c => !c.hasDefault || c.primary)).toBe(true);
  });
  it("preserves the immutable owner-scoped model archive in the publish schema", () => {
    const config = getTableConfig(talkhintProjectModelHistory);
    expect(config.name).toBe("talkhint_project_model_history");
    expect(config.columns.map(c => c.name)).toEqual(["owner_key", "key", "payload"]);
    expect(config.primaryKeys[0].columns.map(c => c.name)).toEqual(["owner_key", "key"]);
    expect(config.foreignKeys[0].reference().foreignTable).toBe(talkhintProjectModels);
  });
});
