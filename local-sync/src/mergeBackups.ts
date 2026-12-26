import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";

const BACKUP_DIR = process.env.STFC_DB_BACKUP_DIR ?? path.resolve("backups");

type TableRow = {
    name: string;
    sql: string | null;
};

type ColumnInfo = {
    cid: number;
    name: string;
    type: string;
    notnull: number;
    dflt_value: any;
    pk: number;
};

function q(name: string) {
    return `"${name.replace(/"/g, '""')}"`;
}

function getTimestampedBackups() {
    return fs.readdirSync(BACKUP_DIR)
        .filter(name =>
            /^combatlogs-\d{4}-\d{2}-\d{2}T.*-vacuum\.db$/i.test(name)
        )
        .map(name => {
            const fullPath = path.join(BACKUP_DIR, name);

            return {
                name,
                path: fullPath,
                mtime: fs.statSync(fullPath).mtimeMs
            };
        })
        .sort((a, b) => b.mtime - a.mtime);
}

const timestamped = getTimestampedBackups();

if (!timestamped.length) {
    throw new Error(
        `No timestamped vacuum backup found in ${BACKUP_DIR}`
    );
}

const newest = timestamped[0].path;

const legacy = path.join(
    BACKUP_DIR,
    "combatlogs.db"
);

if (!fs.existsSync(legacy)) {
    throw new Error(
        `Older archive not found: ${legacy}`
    );
}

const combined = newest.replace(
    /-vacuum\.db$/i,
    "-combined.db"
);

if (fs.existsSync(combined)) {
    throw new Error(
        `Combined output already exists:\n${combined}\n` +
        `Delete or rename it before running again.`
    );
}

console.log("");
console.log("OLDER SOURCE:");
console.log(legacy);

console.log("");
console.log("NEWEST SOURCE:");
console.log(newest);

console.log("");
console.log("OUTPUT:");
console.log(combined);

console.log("");
console.log("Copying newest DB to combined output...");

fs.copyFileSync(newest, combined);

console.log("Copy complete.");

const db = new Database(combined);

try {
    db.pragma("busy_timeout = 60000");
    db.pragma("journal_mode = DELETE");
    db.pragma("synchronous = NORMAL");

    db.prepare(
        `ATTACH DATABASE ? AS olddb`
    ).run(legacy);

    const newTables = db.prepare(`
        SELECT name, sql
        FROM main.sqlite_master
        WHERE type = 'table'
          AND name NOT LIKE 'sqlite_%'
        ORDER BY name
    `).all() as TableRow[];

    const oldTables = new Map(
        (
            db.prepare(`
                SELECT name, sql
                FROM olddb.sqlite_master
                WHERE type = 'table'
                  AND name NOT LIKE 'sqlite_%'
                ORDER BY name
            `).all() as TableRow[]
        ).map(row => [row.name, row])
    );

    console.log("");
    console.log(
        `Newest DB tables: ${newTables.length}`
    );

    console.log(
        `Older DB tables: ${oldTables.size}`
    );

    /*
     * First inspect stfc_events because this is the most
     * important lineage check for the battle database.
     */
    if (
        newTables.some(t => t.name === "stfc_events") &&
        oldTables.has("stfc_events")
    ) {
        const newStats = db.prepare(`
            SELECT
                COUNT(*) AS rows,
                MIN(id) AS min_id,
                MAX(id) AS max_id,
                MIN(timestamp) AS oldest,
                MAX(timestamp) AS newest
            FROM main.stfc_events
        `).get();

        const oldStats = db.prepare(`
            SELECT
                COUNT(*) AS rows,
                MIN(id) AS min_id,
                MAX(id) AS max_id,
                MIN(timestamp) AS oldest,
                MAX(timestamp) AS newest
            FROM olddb.stfc_events
        `).get();

        const onlyOld = db.prepare(`
            SELECT COUNT(*) AS count
            FROM olddb.stfc_events o
            WHERE NOT EXISTS (
                SELECT 1
                FROM main.stfc_events n
                WHERE n.id = o.id
            )
        `).get() as { count: number };

        const sameIdDifferentBattle = db.prepare(`
            SELECT COUNT(*) AS count
            FROM olddb.stfc_events o
            JOIN main.stfc_events n
              ON n.id = o.id
            WHERE
                COALESCE(o.battle_id, '') <>
                COALESCE(n.battle_id, '')
        `).get() as { count: number };

        console.log("");
        console.log("STFC_EVENTS CHECK");
        console.log("-----------------");
        console.log("OLDER:", oldStats);
        console.log("NEWER:", newStats);

        console.log(
            "Rows whose ID exists only in older:",
            onlyOld.count
        );

        console.log(
            "Same ID but different battle_id:",
            sameIdDifferentBattle.count
        );

        /*
         * Do NOT blindly merge if numeric IDs have
         * been reused for different battles.
         */
        if (sameIdDifferentBattle.count > 0) {
            throw new Error(
                "\nMERGE ABORTED.\n\n" +
                `${sameIdDifferentBattle.count} stfc_events IDs ` +
                "refer to different battles between the two databases.\n" +
                "Those IDs would need remapping before the related " +
                "tables could safely be merged."
            );
        }
    }

    db.pragma("foreign_keys = OFF");

    let totalAdded = 0;

    const transaction = db.transaction(() => {
        for (const table of newTables) {
            if (!oldTables.has(table.name)) {
                console.log(
                    `SKIP ${table.name}: not in older DB`
                );
                continue;
            }

            const tableName = q(table.name);

            const newColumns = db.prepare(
                `PRAGMA main.table_info(${tableName})`
            ).all() as ColumnInfo[];

            const oldColumns = db.prepare(
                `PRAGMA olddb.table_info(${tableName})`
            ).all() as ColumnInfo[];

            const oldColumnNames = new Set(
                oldColumns.map(c => c.name)
            );

            const commonColumns = newColumns
                .map(c => c.name)
                .filter(name => oldColumnNames.has(name));

            if (!commonColumns.length) {
                console.log(
                    `SKIP ${table.name}: no common columns`
                );
                continue;
            }

            const pkColumns = newColumns
                .filter(c => c.pk > 0)
                .sort((a, b) => a.pk - b.pk)
                .map(c => c.name)
                .filter(name => oldColumnNames.has(name));

            const columnSql = commonColumns
                .map(q)
                .join(", ");

            const before = (
                db.prepare(`
                    SELECT COUNT(*) AS count
                    FROM main.${tableName}
                `).get() as { count: number }
            ).count;

            if (pkColumns.length > 0) {
                /*
                 * Insert ONLY when the primary key does not
                 * already exist in the newest DB.
                 *
                 * This is different from INSERT OR IGNORE:
                 * we explicitly decide what constitutes an
                 * existing record.
                 */

                const matchSql = pkColumns
                    .map(col =>
                        `n.${q(col)} IS o.${q(col)}`
                    )
                    .join(" AND ");

                db.exec(`
                    INSERT INTO main.${tableName}
                    (${columnSql})

                    SELECT ${commonColumns
                        .map(col => `o.${q(col)}`)
                        .join(", ")}

                    FROM olddb.${tableName} o

                    WHERE NOT EXISTS (
                        SELECT 1
                        FROM main.${tableName} n
                        WHERE ${matchSql}
                    );
                `);
            } else {
                /*
                 * Tables without a declared PK cannot safely
                 * be identified by an arbitrary numeric ID.
                 *
                 * Compare the complete shared row instead.
                 */
                const equalitySql = commonColumns
                    .map(col =>
                        `n.${q(col)} IS o.${q(col)}`
                    )
                    .join(" AND ");

                db.exec(`
                    INSERT INTO main.${tableName}
                    (${columnSql})

                    SELECT ${commonColumns
                        .map(col => `o.${q(col)}`)
                        .join(", ")}

                    FROM olddb.${tableName} o

                    WHERE NOT EXISTS (
                        SELECT 1
                        FROM main.${tableName} n
                        WHERE ${equalitySql}
                    );
                `);
            }

            const after = (
                db.prepare(`
                    SELECT COUNT(*) AS count
                    FROM main.${tableName}
                `).get() as { count: number }
            ).count;

            const added = after - before;

            totalAdded += added;

            console.log(
                `${table.name}: ` +
                `${before.toLocaleString()} -> ` +
                `${after.toLocaleString()} ` +
                `(+${added.toLocaleString()})`
            );
        }
    });

    console.log("");
    console.log("Beginning merge...");
    console.log("");

    transaction();

    console.log("");
    console.log(
        `TOTAL ROWS ADDED: ${totalAdded.toLocaleString()}`
    );

    /*
     * Validate relationships BEFORE declaring success.
     */
    db.pragma("foreign_keys = ON");

    console.log("");
    console.log("Running foreign_key_check...");

    const fkErrors = db.pragma(
        "foreign_key_check"
    ) as any[];

    if (fkErrors.length) {
        console.error("");
        console.error(
            `FOREIGN KEY ERRORS: ${fkErrors.length}`
        );

        console.error(
            fkErrors.slice(0, 100)
        );

        throw new Error(
            "Foreign key validation failed."
        );
    }

    console.log("foreign_key_check: OK");

    console.log("");
    console.log("Running integrity_check...");

    const integrity = db.pragma(
        "integrity_check"
    ) as Array<{
        integrity_check: string;
    }>;

    if (
        integrity.length !== 1 ||
        integrity[0]?.integrity_check !== "ok"
    ) {
        console.error(integrity);

        throw new Error(
            "SQLite integrity_check failed."
        );
    }

    console.log("integrity_check: OK");

    db.prepare(
        `DETACH DATABASE olddb`
    ).run();

    console.log("");
    console.log("==============================");
    console.log("MERGE COMPLETE");
    console.log("==============================");
    console.log(combined);
    console.log("");
    console.log(
        "Neither source database was modified."
    );

} finally {
    db.close();
}