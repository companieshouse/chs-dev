import confirm from "@inquirer/confirm";
import { Command, Config, Flags, ux } from "@oclif/core";
import { execSync } from "child_process";
import fs from "fs";
import { CONSTANTS } from "../model/Constants.js";

import { basename } from "path";
import loadConfig from "../helpers/config-loader.js";
import { Config as ChsDevConfig } from "../model/Config.js";
import { ComposeLogViewer } from "../run/compose-log-viewer.js";
import { DependencyCache } from "../run/dependency-cache.js";
import { DevelopmentMode } from "../run/development-mode.js";
import { DockerCompose } from "../run/docker-compose.js";
import { Inventory } from "../state/inventory.js";
import { PermanentRepositories } from "../state/permanent-repositories.js";
import { StateManager } from "../state/state-manager.js";
import Service from "../model/Service.js";
import { greenBright } from "ansis";
import { OtelGenerator } from "../generator/otel-generator.js";
import { findMissingEnvVars, findOverriddenEnvVars, sharedEnvFiles } from "../helpers/missing-env-vars.js";
import { isModuleService, writeServiceSecrets } from "../helpers/aws-secrets.js";
import { writeServiceEnvFile } from "../helpers/service-env.js";
import { findMissingRepositories, requiresRepository } from "../helpers/service-repository.js";
import { ServiceLoader } from "../run/service-loader.js";
import { documentationLink } from "../helpers/link.js";

type ServicesBuildContext = {
    services: Service[];
    hasNodeBuilder?: boolean;
    hasJavaBuilder?: boolean;
    hasNginxBuilder?: boolean;
    hasNoBuilder?: boolean;
    hasRepositoryBuilder?: boolean
};

const DOCUMENTATION_LINK = "troubleshooting-remedies/correctly-reload-repository-services-using-chs-dev.md";
export default class Up extends Command {

    static description: string = "Brings up the docker-chs-development environment";

    static flags = {
        otel: Flags.boolean({
            aliases: ["otel"],
            default: false,
            description: "Enable OpenTelemetry for tracing"
        }),
        "no-otel": Flags.boolean({
            aliases: ["no-otel"],
            description: "Disable OpenTelemetry for tracing"
        }),
        env: Flags.string({
            aliases: ["env"],
            description: "Set the environment to mimic, this will determine which versions of images are pulled",
            options: ["cidev", "staging", "live"]
        }),
        "pull-secrets": Flags.boolean({
            aliases: ["pull-secrets"],
            default: false,
            description: "Download secrets from AWS Parameter Store into local env files before starting"
        })
    };

    static examples = [
        "$ chs-dev up",
        "$ chs-dev up --otel",
        "$ chs-dev up --no-otel",
        "$ chs-dev up --env cidev",
        "$ chs-dev up --pull-secrets"
    ];

    private readonly dependencyCache: DependencyCache;
    private readonly dockerCompose: DockerCompose;
    private readonly stateManager: StateManager;
    private readonly chsDevConfig: ChsDevConfig;
    private readonly composeLogViewer: ComposeLogViewer;
    private readonly inventory: Inventory;
    private readonly permanentRepositories: PermanentRepositories;
    private readonly otelGenerator: OtelGenerator;
    private servicesBuildContext!: ServicesBuildContext;
    private tagMap: Record<string, string>;

    constructor (argv: string[], config: Config) {
        super(argv, config);

        this.chsDevConfig = loadConfig();

        const logger = {
            log: (msg: string) => this.log(msg)
        };

        this.dockerCompose = new DockerCompose(this.chsDevConfig, logger);

        this.stateManager = new StateManager(this.chsDevConfig.projectPath);
        this.dependencyCache = new DependencyCache(this.chsDevConfig.projectPath);
        this.composeLogViewer = new ComposeLogViewer(this.chsDevConfig, logger);
        this.inventory = new Inventory(this.chsDevConfig.projectPath, config.cacheDir);
        this.permanentRepositories = new PermanentRepositories(this.chsDevConfig, this.inventory);
        this.otelGenerator = new OtelGenerator(this.chsDevConfig.projectPath);
        this.tagMap = {
            cidev: "current-development-cidev",
            staging: "current-staging-staging",
            live: "current-live-live"
        };
    }

    async run (): Promise<any> {
        const { flags } = await this.parse(Up);

        await this.config.runHook(
            "validate-project-state", {
                requiredFiles: [
                    "docker-compose.yaml"
                ],
                suggestionsOnFailure: [
                    "Try rerunning the command from a valid project with docker-compose.yaml",
                    "Try enabling a service you already have enabled to force recreation of docker-compose.yaml file"
                ]
            }
        );

        try {
            await this.config.runHook("ensure-ecr-logged-in", {});
        } catch (error) {
            return this.error(error as Error, {
                suggestions: [
                    "Login to ECR manually and try again"
                ]
            });
        }

        if (flags.env) {
            if (!this.chsDevConfig.dynamicEnv) {
                this.chsDevConfig.dynamicEnv = {};
            }
            this.chsDevConfig.dynamicEnv.TAG = this.tagMap[flags.env];
        }

        this.otelGenerator.modifyGeneratedDockerCompose(flags);

        if (this.hasServicesInDevelopmentMode) {
            try {
                this.servicesBuildContext = this.getServicesBuildContext(this.servicesInDevelopmentMode);
                const hookOptions: Record<string, Service[]> = {
                    services: this.servicesBuildContext.services
                };
                await this.config.runHook("check-development-service-config", hookOptions);
            } catch (error) {
                return this.error(error as Error);
            }
        }

        ux.action.start("Synchronising current services in development mode with inventory");
        await this.synchroniseServicesInDevelopmentMode();
        ux.action.stop();

        ux.action.start("Ensuring all permanent repos are up to date");
        await this.permanentRepositories.ensureAllExistAndAreUpToDate();
        ux.action.stop();

        let customInitOutput = "";
        ux.action.start("Running init shell script");
        try {
            const customScript = `${this.chsDevConfig.projectPath}/${CONSTANTS.SHELL_CUSTOM_INIT_SCRIPT}`;
            customInitOutput = fs.existsSync(customScript)
                ? execSync(customScript, { encoding: "utf-8" })
                : `Skipped init script ${customScript} as not present`;
        } catch (err) {
            this.log("Failed to execute init script: " + err);
        }
        ux.action.stop();
        this.log(customInitOutput);

        this.checkServiceEnvVars();
        if (flags["pull-secrets"]) {
            this.fetchModuleServiceSecrets();
        }

        ux.action.start(`Running chs-dev environment: ${basename(this.chsDevConfig.projectPath)}`);
        try {
            await this.dockerCompose.up();
            await this.handleDevelopmentMode();

        } catch (error) {
            this.log(`\n${"-".repeat(80)}`);
            this.log("Recent Docker Compose Logs:");

            await this.composeLogViewer.view({
                tail: "5",
                follow: false
            });

            this.error(error as Error);
        }
        ux.action.stop();
    }

    /**
     * Refreshes the env files of the services and warns about the variables,
     * referenced by their service-config, that are not defined
     */
    private checkServiceEnvVars (): void {
        const state = this.stateManager.snapshot;
        const excluded = state.excludedServices ?? [];
        const services = new ServiceLoader(this.inventory).loadServices(state)
            .filter(service => !excluded.includes(service.name));

        const missingRepositories = Object.entries(
            findMissingRepositories(this.chsDevConfig.projectPath, services)
        ).map(([repository, names]) => {
            const cloneable = services.some(
                service => names.includes(service.name) && !!service.repository?.url
            );

            return `  ${repository} (${names.join(", ")})${cloneable ? "" : " - cannot be cloned: no repository.url configured for the service"}`;
        });

        if (missingRepositories.length) {
            this.error(
                `Repositories not cloned under repositories/, so their service-config cannot be read:\n${missingRepositories.join("\n")}`,
                {
                    suggestions: [
                        "Clone the repositories listed above into the repositories folder, then run again"
                    ]
                }
            );
        }

        // The init script can add secrets to .env, so the env files are refreshed here
        services.filter(requiresRepository).forEach(service => writeServiceEnvFile(
            this.chsDevConfig.projectPath, service, sharedEnvFiles(this.chsDevConfig.env)
        ));

        const overridden = Object.entries(
            findOverriddenEnvVars(this.chsDevConfig.projectPath, services.filter(requiresRepository), this.chsDevConfig.env)
        ).flatMap(([service, entries]) => entries.map(
            ({ name, by, over }) => `  ${service}: ${name} from ${by} replaces the value in ${over}`
        ));

        if (overridden.length) {
            this.warn(`Variables defined more than once in the container env (the last definition wins):\n${overridden.join("\n")}`);
        }

        const missing = findMissingEnvVars(
            this.chsDevConfig.projectPath, services, this.chsDevConfig.env
        );

        const lines = Object.entries(missing).map(
            ([service, names]) => `  ${service}: ${names.join(", ")}`
        );

        if (lines.length) {
            this.warn(`Variables referenced by the service env files which are not defined (left for compose to interpolate):\n${lines.join("\n")}`);
        }
    }

    /**
     * Writes <service>.env files, from the AWS Parameter Store secrets, for the
     * services defined under services/modules and the global ones
     */
    private fetchModuleServiceSecrets (): void {
        const state = this.stateManager.snapshot;
        const excluded = state.excludedServices ?? [];
        const moduleServices = new ServiceLoader(this.inventory).loadServices(state)
            .filter(service => !excluded.includes(service.name) && isModuleService(service))
            .map(service => service.name);
        // "global" yields global.env from /global-cidev/
        const services = ["global", ...moduleServices];

        ux.action.start(`Fetching secrets from AWS Parameter Store (profile: ${process.env.AWS_PROFILE ?? "default"})`);
        for (const service of services) {
            try {
                writeServiceSecrets(service);
            } catch (error) {
                this.warn(`Failed to fetch secrets for ${service}: ${(error as Error).message}`);
            }
        }
        ux.action.stop();
    }

    private get hasServicesInDevelopmentMode (): boolean {
        return this.servicesInDevelopmentMode.length > 0;
    }

    private get servicesInDevelopmentMode (): string[] {
        return this.stateManager.snapshot.servicesWithLiveUpdate;
    }

    private getServicesBuildContext (services: string[]): ServicesBuildContext {
        return services.reduce((builderMap, serviceName) => {
            const service = this.inventory.services.find(
                s => s.name === serviceName && !s.source.includes("tilt/")
            );
            if (service) {
                const builder = service.builder || "undefined";
                if (builder === "node") {
                    builderMap.hasNodeBuilder = true;
                } else if (builder.includes("java")) {
                    builderMap.hasJavaBuilder = true;
                } else if (builder === "nginx") {
                    builderMap.hasNginxBuilder = true;
                } else if (builder === "repository") {
                    builderMap.hasRepositoryBuilder = true;
                } else if (!builder || builder === "undefined") {
                    builderMap.hasNoBuilder = true;
                }
                if (!Array.isArray(builderMap.services)) {
                    builderMap.services = [];
                }
                builderMap.services.push(service);
            }
            return builderMap;
        }, {} as ServicesBuildContext);
    }

    private async synchroniseServicesInDevelopmentMode (): Promise<any> {
        for (const serviceInDevelopmentMode of this.stateManager.snapshot.servicesWithLiveUpdate) {
            await this.config.runHook("generate-development-docker-compose", {
                serviceName: serviceInDevelopmentMode
            });
        }
    }

    private handleReloadInstructions (builders: ServicesBuildContext): void {
        const instructions: string[] = [];
        const { hasNodeBuilder, hasJavaBuilder, hasNginxBuilder, hasRepositoryBuilder, hasNoBuilder } = builders;

        if (hasNodeBuilder) {
            instructions.push("Node Applications: Automatically sync changes.\n");
        }

        if (hasJavaBuilder || hasNginxBuilder) {
            instructions.push("Java and Nginx Applications: To sync changes, run: '$ chs-dev reload <serviceName>'.\n");
        }

        if (hasRepositoryBuilder || hasNoBuilder) {
            instructions.push(`Repository Applications[Java, Go and Perl]: For the build and sync procedure, refer to ${documentationLink(DOCUMENTATION_LINK)}. \n`);
        }

        if (instructions.length > 0) {
            this.log(instructions.join("\n"));
        }
    }

    private handleWaitReadyInstructions (builders: ServicesBuildContext): void {
        const { services, hasNodeBuilder, hasJavaBuilder, hasNginxBuilder, hasRepositoryBuilder, hasNoBuilder } = builders;
        const serviceNames = services.map(service => service.name).join(", ");

        if (hasNodeBuilder || hasJavaBuilder || hasRepositoryBuilder || hasNoBuilder) {
            this.log(`Waiting for Services: ${serviceNames} to be ready...\n`);
        }

        // Logic to be moved to dockerComposeWatchLogHandler once there is a way to track nginx logs
        if (hasNginxBuilder) {
            const serviceNames = services.filter(service => service.builder === "nginx").map(service => service.name).join(", ");
            const timestamp = new Date().toISOString();
            this.log((greenBright(`${timestamp} - Service: ${serviceNames} ready!`)));
        }

    }

    private handleHealthCheck (builders: ServicesBuildContext): void {
        const { services, hasJavaBuilder, hasRepositoryBuilder, hasNoBuilder } = builders;
        if (hasJavaBuilder || hasRepositoryBuilder || hasNoBuilder) {
            const javaRepositoryAndNoBuilderServicesNames = services.length > 1
                ? services.filter(service => {
                    return service.builder.includes("java") || service.builder.includes("repository") || !service.builder;
                }).map(service => service.name)
                : [services[0].name];
            this.dockerCompose.healthCheck(javaRepositoryAndNoBuilderServicesNames);
        }
    }

    private async handleDevelopmentMode (): Promise<void> {
        if (this.hasServicesInDevelopmentMode) {
            const builderContext = this.servicesBuildContext;
            const { hasNodeBuilder, hasNginxBuilder } = builderContext;

            this.log(
                `Running services in development mode ${hasNodeBuilder || hasNginxBuilder ? " - watching for changes." : "."} \n`
            );

            this.handleReloadInstructions(builderContext);

            this.handleWaitReadyInstructions(builderContext);

            this.handleHealthCheck(builderContext);

            const logsArgs = {
                serviceNames: this.servicesInDevelopmentMode,
                tail: "10",
                follow: true
            };
            if (hasNodeBuilder || hasNginxBuilder) {
                const developmentMode = new DevelopmentMode(this.dockerCompose, logsArgs);
                await developmentMode.start((prompt) => confirm({
                    message: prompt
                }));
            }
        }
    }
}
