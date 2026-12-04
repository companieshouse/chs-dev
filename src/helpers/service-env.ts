import { mkdirSync, writeFileSync } from "fs";
import { EOL } from "os";
import { dirname, join } from "path";
import CONSTANTS from "../model/Constants.js";
import Service from "../model/Service.js";
import { parseEnvFile } from "./env-file.js";
import { serviceConfigFilePath } from "./service-repository.js";

type ServiceRef = Pick<Service, "name" | "module" | "repository">;

export type EnvLayer = "shared" | "service-vars" | "template";

export type UnresolvedReference = { name: string, layer: EnvLayer };

export type OverriddenVariable = { name: string, by: string, over: string };

export type ResolvedServiceEnv = {
    // Variables used to interpolate the template (and the compose files)
    interpolation: Record<string, string>,
    // Variables injected in the container: the keys of the template only
    env: Record<string, string>,
    // Literal variables of local-secrets/global.env and local-secrets/<service>.env
    secrets: { global: Record<string, string>, service: Record<string, string> },
    unresolved: UnresolvedReference[],
    // Variables of the secrets files which replace a value set by a file before them
    overridden: OverriddenVariable[]
};

// Marks the start of a reference which could not be resolved, so it can be
// left for docker compose to interpolate
const UNRESOLVED = "\u0000";

const REFERENCE = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?:(:?[-+?=])([^}]*))?\}/g;

/**
 * Expands the ${VAR}, ${VAR:-default}, ${VAR-default} and ${VAR:+alternative}
 * references of a value. References to variables which are not defined, and
 * have no default, are left in place (marked) and reported through unresolved.
 */
const expand = (value: string, vars: Record<string, string | undefined>, unresolved: string[]): string =>
    value.replace(REFERENCE, (_, name: string, operator: string | undefined, operand: string | undefined) => {
        const current = vars[name];
        const isSet = operator?.startsWith(":") ? !!current : typeof current !== "undefined";

        switch (operator?.replace(":", "")) {
        case "-":
        case "=":
            return isSet ? current! : expand(operand ?? "", vars, unresolved);
        case "+":
            return isSet ? expand(operand ?? "", vars, unresolved) : "";
        default:
            if (typeof current === "undefined") {
                unresolved.push(name);
                return `${UNRESOLVED}{${name}${operator ?? ""}${operand ?? ""}}`;
            }
            return current;
        }
    });

/**
 * Applies an env file on top of the variables so far: each value is expanded
 * against the variables so far (including the file's own earlier entries), so
 * that a service file can build upon the values of the layers below it.
 */
const applyLayer = (
    vars: Record<string, string>, entries: Record<string, string>, layer: EnvLayer, unresolved: UnresolvedReference[]
): Record<string, string> => {
    const result = { ...vars };

    Object.entries(entries).forEach(([key, value]) => {
        const missing: string[] = [];

        result[key] = expand(value, { ...process.env, ...result }, missing);
        missing.forEach(name => unresolved.push({ name, layer }));
    });

    return result;
};

/**
 * Resolves the env of a service. The variables used for interpolation are
 * sourced in order (later ones win) from:
 *
 * 1. the shared project env files (COMPOSE_ENV_FILES, by default global.env
 *    and .env - where the secrets retrieved from the param store end up)
 * 2. service-config/profiles/local/service.vars in the service's repository
 *
 * The env injected in the container is service-config/service.env of the
 * repository (the template), with its references resolved against the
 * variables above, plus the literal local-secrets/global.env and
 * local-secrets/<service>.env.
 */
export const resolveServiceEnv = (
    projectPath: string, service: Pick<Service, "name" | "repository">, sharedFiles: string[]
): ResolvedServiceEnv => {
    const unresolved: UnresolvedReference[] = [];

    let interpolation = sharedFiles.reduce(
        (vars, file) => applyLayer(vars, parseEnvFile(join(projectPath, file)), "shared", unresolved), {} as Record<string, string>
    );

    interpolation = applyLayer(
        interpolation,
        parseEnvFile(join(projectPath, serviceConfigFilePath(service, CONSTANTS.SERVICE_LOCAL_VARS))),
        "service-vars",
        unresolved
    );

    const templateEntries = parseEnvFile(join(projectPath, serviceConfigFilePath(service, CONSTANTS.SERVICE_ENV_TEMPLATE)));
    const resolved = applyLayer(interpolation, templateEntries, "template", unresolved);

    const env = Object.fromEntries(Object.keys(templateEntries).map(key => [key, resolved[key]]));
    const globalSecrets = parseEnvFile(join(projectPath, CONSTANTS.SECRETS_DIRECTORY, CONSTANTS.SECRETS_GLOBAL_FILE));
    const serviceSecrets = parseEnvFile(join(projectPath, CONSTANTS.SECRETS_DIRECTORY, `${service.name}.env`));
    const globalName = `${CONSTANTS.SECRETS_DIRECTORY}/${CONSTANTS.SECRETS_GLOBAL_FILE}`;
    const serviceName = `${CONSTANTS.SECRETS_DIRECTORY}/${service.name}.env`;

    const overridden: OverriddenVariable[] = [
        ...Object.keys(globalSecrets).filter(name => name in env).map(name => ({ name, by: globalName, over: "the service template" })),
        ...Object.keys(serviceSecrets).flatMap(name =>
            name in globalSecrets
                ? [{ name, by: serviceName, over: globalName }]
                : name in env ? [{ name, by: serviceName, over: "the service template" }] : []
        )
    ];

    return {
        interpolation,
        env,
        secrets: { global: globalSecrets, service: serviceSecrets },
        unresolved,
        overridden
    };
};

// Single quotes keep compose from interpolating; unresolved references are
// left unquoted-escaped for compose to resolve
const formatValue = (value: string): string => {
    if (!value.includes(UNRESOLVED)) {
        return value.includes("'") || /[\r\n]/.test(value)
            ? `"${value.replace(/\\/g, "\\\\").replace(/"/g, "\\\"").replace(/\$/g, "$$$$").replace(/\r/g, "\\r").replace(/\n/g, "\\n")}"`
            : `'${value}'`;
    }

    const escaped = value
        .split(UNRESOLVED)
        .map((part, index) => index === 0 ? part.replace(/\$/g, "$$$$") : `\${${part.replace(/^\{/, "").replace(/\$/g, "$$$$")}`)
        .join("");

    return `"${escaped.replace(/"/g, "\\\"")}"`;
};

const writeEnvFile = (path: string, env: Record<string, string>): void => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, [
        "# DO NOT MODIFY THIS FILE MANUALLY - this file is generated automatically and changes may be lost",
        ...Object.entries(env).map(([key, value]) => `${key}=${formatValue(value)}`),
        ""
    ].join(EOL));
};

/**
 * Path of the generated env file of a service (the resolved template)
 */
export const generatedEnvFilePath = (projectPath: string, service: Pick<Service, "name">): string =>
    join(projectPath, CONSTANTS.ENV_OVERRIDES_DIRECTORY, `${service.name}.env`);

/**
 * Path of the generated env file used to interpolate the compose files of a
 * service
 */
export const interpolationEnvFilePath = (projectPath: string, service: Pick<Service, "name">): string =>
    join(projectPath, CONSTANTS.ENV_OVERRIDES_DIRECTORY, `${service.name}.interpolation.env`);

const secretsEnvFilePath = (projectPath: string, name: string): string =>
    join(projectPath, CONSTANTS.ENV_OVERRIDES_DIRECTORY, `${name}.secrets.env`);

export type WrittenServiceEnv = {
    // env_file entries of the container, later ones win: the resolved
    // template, then the global secrets, then the service secrets
    envFiles: string[],
    interpolationPath: string,
    unresolved: UnresolvedReference[]
};

/**
 * Writes the container env files of the service (the resolved template and
 * literal copies of its secrets, so compose does not interpolate them) and
 * the interpolation env file. The files are always written, even when empty,
 * so the paths referenced by the generated compose files stay valid and a
 * later refresh (see up) picks up variables added afterwards.
 */
export const writeServiceEnvFile = (
    projectPath: string, service: ServiceRef, sharedFiles: string[]
): WrittenServiceEnv => {
    const { env, interpolation, secrets, unresolved } = resolveServiceEnv(projectPath, service, sharedFiles);
    const result: WrittenServiceEnv = { envFiles: [], interpolationPath: interpolationEnvFilePath(projectPath, service), unresolved };

    writeEnvFile(result.interpolationPath, interpolation);

    const files: [string, Record<string, string>][] = [
        [generatedEnvFilePath(projectPath, service), env],
        [secretsEnvFilePath(projectPath, "global"), secrets.global],
        [secretsEnvFilePath(projectPath, service.name), secrets.service]
    ];

    files.forEach(([path, entries]) => {
        writeEnvFile(path, entries);
        result.envFiles.push(path);
    });

    return result;
};
