import { execFileSync } from "child_process";
import { mkdirSync, writeFileSync } from "fs";
import { EOL, homedir } from "os";
import { join } from "path";
import CONSTANTS from "../model/Constants.js";
import Service from "../model/Service.js";

// ssm get-parameters accepts at most 10 names per call
const GET_PARAMETERS_BATCH_SIZE = 10;

const aws = (args: string[]): string =>
    execFileSync("aws", args, { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });

export const isModuleService = (service: Pick<Service, "source">): boolean =>
    service.source.includes("/services/modules/") && !service.source.includes("/services/infrastructure/");

export const localSecretsDirectory = (): string =>
    join(homedir(), "docker-chs-development", CONSTANTS.LOCAL_SECRETS_DIRECTORY);

/**
 * Names of the Parameter Store parameters of the service: /<service>-cidev/<varname>
 */
export const listServiceParameterNames = (serviceName: string): string[] =>
    JSON.parse(aws([
        "ssm", "describe-parameters",
        "--parameter-filters", `Key=Name,Option=BeginsWith,Values=/${serviceName}-cidev/`,
        "--query", "Parameters[].Name",
        "--output", "json"
    ]) || "[]") as string[];

const getParameterValues = (names: string[]): Record<string, string> => {
    const values: Record<string, string> = {};

    for (let i = 0; i < names.length; i += GET_PARAMETERS_BATCH_SIZE) {
        const output = aws([
            "ssm", "get-parameters",
            "--names", ...names.slice(i, i + GET_PARAMETERS_BATCH_SIZE),
            "--with-decryption",
            "--query", "Parameters[].[Name,Value]",
            "--output", "json"
        ]);

        for (const [name, value] of JSON.parse(output) as Array<[string, string]>) {
            values[name] = value;
        }
    }

    return values;
};

/**
 * Writes <service>.env, with a VARNAME=value line for each parameter of the
 * service, in the local secrets directory. Uses the AWS_PROFILE of the
 * environment. Returns the path written, or undefined if there are no parameters.
 */
export const writeServiceSecrets = (serviceName: string, directory: string = localSecretsDirectory()): string | undefined => {
    const names = listServiceParameterNames(serviceName);

    if (!names.length) {
        return undefined;
    }

    const values = getParameterValues(names);
    const lines = names
        .filter(name => name in values)
        .map(name => `${name.substring(name.lastIndexOf("/") + 1).toUpperCase()}=${values[name]}`);

    mkdirSync(directory, { recursive: true });
    const file = join(directory, `${serviceName}.env`);
    writeFileSync(file, lines.join(EOL) + EOL, { mode: 0o600 });

    return file;
};
