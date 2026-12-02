/* eslint-disable no-template-curly-in-string */
import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { resolveServiceEnv, writeServiceEnvFile } from "../../src/helpers/service-env";

describe("service-env", () => {
    let dir: string;
    const service = { name: "svc", module: "m", repository: { url: "git@github.com:companieshouse/svc-repo.git" } } as any;
    const shared = ["global.env", ".env"];

    beforeAll(() => {
        dir = mkdtempSync("service-env");
        const config = join(dir, "repositories/svc-repo/service-config");

        mkdirSync(join(config, "profiles/local"), { recursive: true });
        mkdirSync(join(dir, "secrets"), { recursive: true });
        writeFileSync(join(dir, "global.env"), "API_LOCAL_URL=http://local\nKEEP=shared\n");
        writeFileSync(join(dir, ".env"), "SECRET=s3cr$t\n");
        writeFileSync(join(config, "profiles/local/service.vars"), "KEEP=local\nBUILT=${KEEP}-x\n");
        writeFileSync(join(config, "service.env"), [
            "API_LOCAL_URL=\"${API_LOCAL_URL}\"",
            "TOKEN=${SECRET}",
            "VAULT=${VAULT_ONLY}",
            "DEFAULTED=${NOPE:-d}",
            "KEEP=${KEEP}",
            "BUILT=${BUILT}"
        ].join("\n"));
        writeFileSync(join(dir, "secrets/global.env"), "G=$global\n");
        writeFileSync(join(dir, "secrets/svc.env"), "S=$svc\n");
    });

    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    it("resolves the template against the shared env files then the local service vars", () => {
        const { env, interpolation, secrets, unresolved } = resolveServiceEnv(dir, service, shared);

        expect(env).toMatchObject({
            API_LOCAL_URL: "http://local",
            TOKEN: "s3cr$t",
            DEFAULTED: "d",
            KEEP: "local",
            BUILT: "local-x"
        });
        expect(Object.keys(env).sort()).toEqual(["API_LOCAL_URL", "BUILT", "DEFAULTED", "KEEP", "TOKEN", "VAULT"]);
        expect(interpolation).toMatchObject({ SECRET: "s3cr$t", KEEP: "local", BUILT: "local-x" });
        expect(secrets).toEqual({ global: { G: "$global" }, service: { S: "$svc" } });
        expect(unresolved).toEqual([{ name: "VAULT_ONLY", layer: "template" }]);
    });

    it("writes values literally so compose does not interpolate them, leaving unresolved references to compose", () => {
        const { envFiles } = writeServiceEnvFile(dir, service, shared);

        expect(envFiles.map(file => file.split("/").pop())).toEqual(["svc.env", "global.secrets.env", "svc.secrets.env"]);
        expect(readFileSync(envFiles[0]).toString("utf8")).toContain("TOKEN='s3cr$t'");
        expect(readFileSync(envFiles[0]).toString("utf8")).toContain("VAULT=\"${VAULT_ONLY}\"");
        expect(readFileSync(envFiles[1]).toString("utf8")).toContain("G='$global'");
        expect(readFileSync(envFiles[2]).toString("utf8")).toContain("S='$svc'");
    });
});
