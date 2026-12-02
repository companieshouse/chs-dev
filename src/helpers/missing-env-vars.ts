import CONSTANTS from "../model/Constants.js";
import Service from "../model/Service.js";
import { resolveServiceEnv } from "./service-env.js";

export type MissingEnvVars = Record<string, string[]>;

/**
 * Lists the shared env files from the COMPOSE_ENV_FILES entry of the chs-dev
 * config env (later files win), falling back to the defaults.
 */
export const sharedEnvFiles = (configEnv: Record<string, string> = {}): string[] => {
    const files = (configEnv.COMPOSE_ENV_FILES ?? "")
        .split(",")
        .map(file => file.trim())
        .filter(Boolean);

    return files.length ? files : CONSTANTS.DEFAULT_COMPOSE_ENV_FILES;
};

/**
 * Finds, per service, the variables referenced by the shared env files, the
 * local service vars or the service template which are not defined by any
 * layer below them nor in the process environment.
 */
export const findMissingEnvVars = (
    projectPath: string, services: Pick<Service, "name" | "repository">[], configEnv: Record<string, string> = {}
): MissingEnvVars =>
    services.reduce((missing, service) => {
        const { unresolved } = resolveServiceEnv(projectPath, service, sharedEnvFiles(configEnv));
        const names = [...new Set(unresolved.map(({ name }) => name))];

        if (names.length) {
            missing[service.name] = names;
        }
        return missing;
    }, {} as MissingEnvVars);
