/* eslint-disable no-template-curly-in-string */
import { afterAll, beforeAll, expect, jest } from "@jest/globals";

import fs, { copyFileSync, Dirent, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { execFileSync } from "child_process";
import { DockerComposeFileGenerator } from "../../src/generator/docker-compose-file-generator";
import { Service } from "../../src/model/Service";
import path, { join, resolve } from "path";
import { parse, stringify } from "yaml";
import { getBuilder as getBuilderMock } from "../../src/state/builders";
import { generateServiceSpec } from "../utils/docker-compose-spec";
import DevelopmentDockerComposeFactory from "../../src/generator/development/development-docker-compose-factory";
import { DockerComposeSpec } from "../../src/model/DockerComposeSpec";
import ExclusionDockerComposeSpecFactory from "../../src/generator/exclusion/exclusion-docker-compose-factory";

const developmentDockerComposeSpecFactoryMock = {
    create: jest.fn()
};

const services: (Service & {
            liveUpdate: boolean
        })[] = [
            {
                name: "service-one",
                module: "module-one",
                source: "services/modules/module-one/service-one.docker-compose.yaml",
                dependsOn: [],
                builder: "java",
                metadata: {
                    ingressRoute: "Path('One')"
                },
                repository: null,
                liveUpdate: false
            },
            {
                name: "service-two",
                module: "module-one",
                source: "services/modules/module-one/service-two.docker-compose.yaml",
                dependsOn: [],
                builder: "node",
                metadata: {
                    ingressRoute: "Path(\"two\")"
                },
                repository: null,
                liveUpdate: false
            },
            {
                name: "service-three",
                module: "module-two",
                source: "services/modules/module-two/service-three.docker-compose.yaml",
                dependsOn: [],
                builder: "repository",
                metadata: {},
                repository: null,
                liveUpdate: true
            },
            {
                name: "service-four",
                module: "module-three",
                source: "services/modules/module-three/service-four.docker-compose.yaml",
                dependsOn: [],
                builder: "",
                metadata: {
                    ingressRoute: "Path(\"four\")",
                    healthcheck: "ping me"
                },
                repository: null,
                liveUpdate: true
            },
            {
                name: "service-five",
                module: "module-one",
                source: "services/modules/module-one/service-five.docker-compose.yaml",
                dependsOn: [],
                builder: "java",
                metadata: {
                    languageMajorVersion: "17"
                },
                repository: null,
                liveUpdate: false
            },
            {
                name: "service-six",
                module: "module-one",
                source: "services/modules/module-one/service-six.docker-compose.yaml",
                dependsOn: [],
                builder: "node",
                metadata: {
                    languageMajorVersion: "18",
                    ingressRoute: "Path(\"six\")"
                },
                repository: null,
                liveUpdate: false
            },
            {
                name: "service-nine",
                module: "module-one",
                source: "services/modules/module-one/service-nine.docker-compose.yaml",
                dependsOn: [],
                builder: "node",
                metadata: {
                    languageMajorVersion: "18",
                    ingressRoute: "Path(\"nine\")",
                    entrypoint: "docker_start.sh",
                    buildOutputDir: "out/"
                },
                repository: null,
                liveUpdate: false
            },
            {
                name: "service-seven",
                module: "module-two",
                source: "services/modules/module-two/service-seven.docker-compose.yaml",
                dependsOn: [],
                builder: "repository",
                metadata: {
                    repoContext: "tilt/",
                    ingressRoute: "Path(\"my-route\")"
                },
                repository: null,
                liveUpdate: true
            },
            {
                name: "service-eight",
                module: "module-two",
                source: "services/modules/module-two/service-eight.docker-compose.yaml",
                dependsOn: [],
                builder: "repository",
                metadata: {
                    repoContext: "tilt/",
                    ingressRoute: "Path(\"my-route\")",
                    healthcheck: "curl http://localhost"
                },
                repository: null,
                liveUpdate: true
            }
        ];

jest.mock("../../src/state/builders");
jest.mock("../../src/generator/development/development-docker-compose-factory");

describe("DockerComposeFileGenerator", () => {
    let tempDir: string;
    let moduleDir: string;
    let dockerComposeFileGenerator: DockerComposeFileGenerator;
    let exclusionFactory: ExclusionDockerComposeSpecFactory;
    let excludedServices: string[];

    beforeAll(() => {
        tempDir = resolve(mkdtempSync("docker-compose-file-gen"));
        moduleDir = join(tempDir, "services/modules/module-one");
        excludedServices = ["service-three", "service-four", "service-five", "service-six", "service-seven", "service-eight"];

        mkdirSync(join(tempDir, "local"));
        mkdirSync(join(tempDir, "exclusion-runnable-services"));
        mkdirSync(moduleDir, { recursive: true });
    });

    afterAll(() => {
        rmSync(tempDir, { recursive: true, force: true });
    });

    beforeEach(() => {
        dockerComposeFileGenerator = new DockerComposeFileGenerator(resolve(tempDir));
        exclusionFactory = new ExclusionDockerComposeSpecFactory();
        mkdirSync(join(tempDir, "services/infrastructure/"), { recursive: true });

        copyFileSync(
            join(process.cwd(), "test/data/docker-compose-file-generator/docker-compose.yaml"),
            join(tempDir, "services/infrastructure/docker-compose.yaml")
        );
    });

    describe("generateDockerComposeFile", () => {

        it("correctly generates docker compose file, no exclusions", () => {
            dockerComposeFileGenerator.generateDockerComposeFile(
                services, { runnableServices: [], infrastructureSources: [] }
            );

            const dockerComposeOutputFile = join(tempDir, "docker-compose.yaml");

            expect(existsSync(dockerComposeOutputFile)).toBe(true);

            const dockerComposeOutput = parse(readFileSync(dockerComposeOutputFile).toString("utf8"));
            dockerComposeOutput.include = services.map(
                (service) => service.liveUpdate ? `./local/${service.name}/docker-compose.yaml` : service.source
            );

            services.forEach((service) => {
                if (service.name === "service-eight" || service.name === "service-four") {
                    dockerComposeOutput.services["ingress-proxy"].depends_on[service.name] = {
                        condition: "service_healthy",
                        restart: true
                    };
                } else if (service.name !== "service-five" && service.name !== "service-three") {
                    dockerComposeOutput.services["ingress-proxy"].depends_on[service.name] =
                {
                    condition: "service_started",
                    restart: true
                };
                }

            });

            expect(dockerComposeOutput).toMatchSnapshot();
        });

    });

    describe("generateDockerComposeFile env files", () => {
        const envService = {
            ...services[0],
            name: "env-service",
            source: "services/modules/module-one/env-service.docker-compose.yaml",
            repository: { url: "git@github.com:companieshouse/env-repo.git" },
            liveUpdate: false
        } as unknown as Service & { liveUpdate: boolean };

        afterEach(() => {
            rmSync(join(tempDir, ".env"), { force: true });
            rmSync(join(tempDir, "global.env"), { force: true });
            rmSync(join(tempDir, "repositories"), { recursive: true, force: true });
            rmSync(join(tempDir, "local-secrets"), { recursive: true, force: true });
        });

        const writeTemplate = (content: string) => {
            const configDirectory = join(tempDir, "repositories/env-repo/service-config");

            mkdirSync(join(configDirectory, "profiles/local"), { recursive: true });
            writeFileSync(join(configDirectory, "service.env"), content);
        };

        it("interpolates with the shared env and local vars, and sets the template and the literal secrets as env_file of the service", () => {
            mkdirSync(join(tempDir, "local-secrets"), { recursive: true });
            writeFileSync(join(tempDir, "local-secrets/global.env"), "G=$g");
            writeFileSync(join(tempDir, "local-secrets/env-service.env"), "S=$s");
            writeFileSync(join(tempDir, ".env"), "A=1");
            writeFileSync(join(tempDir, "global.env"), "A=2");
            writeTemplate("B=${B}\nC=${A}");
            writeFileSync(join(tempDir, "repositories/env-repo/service-config/profiles/local/service.vars"), "B=3");

            dockerComposeFileGenerator.generateDockerComposeFile([envService]);

            const output = parse(readFileSync(join(tempDir, "docker-compose.yaml")).toString("utf8"));
            const envFile = join(tempDir, "local/env-overrides/env-service.env");
            const interpolationFile = join(tempDir, "local/env-overrides/env-service.interpolation.env");
            const overrideFile = join(tempDir, "local/env-overrides/env-service.docker-compose.yaml");
            const globalSecrets = join(tempDir, "local/env-overrides/global.secrets.env");
            const serviceSecrets = join(tempDir, "local/env-overrides/env-service.secrets.env");

            expect(output.include).toEqual([{
                path: [envService.source, overrideFile],
                env_file: [interpolationFile]
            }]);
            expect(parse(readFileSync(overrideFile).toString("utf8"))).toEqual({
                services: { "env-service": { env_file: [envFile, globalSecrets, serviceSecrets] } }
            });
            expect(readFileSync(interpolationFile).toString("utf8")).toContain("A='1'");
            expect(readFileSync(interpolationFile).toString("utf8")).toContain("B='3'");
            expect(readFileSync(envFile).toString("utf8")).toContain("B='3'");
            expect(readFileSync(envFile).toString("utf8")).toContain("C='1'");
            expect(readFileSync(envFile).toString("utf8")).not.toContain("A=");
            expect(readFileSync(globalSecrets).toString("utf8")).toContain("G='$g'");
            expect(readFileSync(serviceSecrets).toString("utf8")).toContain("S='$s'");
        });

        it("references env files even when empty, so values added later are picked up by a refresh", () => {
            dockerComposeFileGenerator.generateDockerComposeFile([envService]);

            const overrides = join(tempDir, "local/env-overrides");
            const override = parse(readFileSync(join(overrides, "env-service.docker-compose.yaml")).toString("utf8"));

            expect(override.services["env-service"].env_file).toEqual([
                join(overrides, "env-service.env"),
                join(overrides, "global.secrets.env"),
                join(overrides, "env-service.secrets.env")
            ]);
            override.services["env-service"].env_file.forEach((file: string) => expect(existsSync(file)).toBe(true));
        });

        it("applies the same env file to a service in development mode, using its local compose file", () => {
            mkdirSync(join(tempDir, "repositories/env-repo"), { recursive: true });
            writeFileSync(join(tempDir, ".env"), "A=1");
            writeTemplate("B=${B}");
            writeFileSync(join(tempDir, "repositories/env-repo/service-config/profiles/local/service.vars"), "B=3");

            dockerComposeFileGenerator.generateDockerComposeFile([{ ...envService, liveUpdate: true }]);

            const output = parse(readFileSync(join(tempDir, "docker-compose.yaml")).toString("utf8"));
            const overrideFile = join(tempDir, "local/env-overrides/env-service.docker-compose.yaml");

            expect(output.include).toEqual([{
                path: [join(tempDir, "local", "env-service", "docker-compose.yaml"), overrideFile],
                env_file: [join(tempDir, "local/env-overrides/env-service.interpolation.env")]
            }]);
        });

        it("defines TAG from the latest release tag of the service repository", () => {
            const repo = join(tempDir, "repositories/env-repo");
            const git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { stdio: "ignore" });

            mkdirSync(repo, { recursive: true });
            git("init");
            git("commit", "--allow-empty", "-m", "one", "--no-gpg-sign");
            git("tag", "2.1.533");
            git("tag", "latest");
            git("commit", "--allow-empty", "-m", "two", "--no-gpg-sign");

            dockerComposeFileGenerator.generateDockerComposeFile([envService]);

            const output = parse(readFileSync(join(tempDir, "docker-compose.yaml")).toString("utf8"));
            const tagFile = join(tempDir, "local/env-overrides/env-repo.tag.env");

            expect(output.include[0].env_file).toEqual([
                join(tempDir, "local/env-overrides/env-service.interpolation.env"), tagFile
            ]);
            expect(readFileSync(tagFile).toString("utf8").trim()).toBe("TAG=2.1.533");
        });
    });

    describe("generateDockerComposeFile without env", () => {
        it("includes the service by path only", () => {
            const service = { ...services[0], name: "env-service", module: "infrastructure", source: "x.docker-compose.yaml", liveUpdate: false } as unknown as Service & { liveUpdate: boolean };

            dockerComposeFileGenerator.generateDockerComposeFile([service]);
            expect(parse(readFileSync(join(tempDir, "docker-compose.yaml")).toString("utf8")).include)
                .toEqual(["x.docker-compose.yaml"]);
        });
    });

    describe("generateDevelopmentServiceDockerComposeFile without builderVersion", () => {
        let serviceDockerComposeFile: string;

        beforeEach(() => {
            serviceDockerComposeFile = join(moduleDir, "service.docker-compose.yaml");

            copyFileSync(
                join(process.cwd(), "test/data/docker-compose-file-generator/service.docker-compose.yaml"),
                serviceDockerComposeFile
            );

            rmSync(
                join(tempDir, "local/service-one"),
                {
                    force: true,
                    recursive: true
                }
            );

            // @ts-expect-error
            DevelopmentDockerComposeFactory.mockReturnValue(
                developmentDockerComposeSpecFactoryMock
            );
        });

        it("gets builder for request", () => {
            const initialServiceDefinition = parse(readFileSync(serviceDockerComposeFile).toString("utf8"));

            initialServiceDefinition.services["service-one"].labels = [
                ...(initialServiceDefinition.services["service-one"].labels),
                "chs.local.builder=node"
            ];

            writeFileSync(
                serviceDockerComposeFile,
                stringify(initialServiceDefinition),
                {
                    flag: "w"
                }
            );

            const service: Service = {
                name: "service-one",
                module: "module-one",
                source: serviceDockerComposeFile,
                repository: null,
                dependsOn: [],
                builder: "node",
                metadata: {}
            };

            const generatedDevDockerCompSpec: DockerComposeSpec = generateServiceSpec(service);
            generatedDevDockerCompSpec.services[service.name].labels = [
                // @ts-expect-error
                ...generatedDevDockerCompSpec.services[service.name].labels,
                "test.output=true"
            ];

            developmentDockerComposeSpecFactoryMock.create.mockReturnValue(
                generatedDevDockerCompSpec
            );

            dockerComposeFileGenerator.generateDevelopmentServiceDockerComposeFile(service, undefined);

            expect(getBuilderMock).toHaveBeenCalledWith(
                resolve(tempDir), "node", undefined
            );
        });

        it("generates docker compose spec using factory", () => {
            const initialServiceDefinition = parse(readFileSync(serviceDockerComposeFile).toString("utf8"));

            initialServiceDefinition.services["service-one"].labels = [
                ...(initialServiceDefinition.services["service-one"].labels),
                "chs.local.builder=node"
            ];

            const builderSpec = {
                name: "node",
                version: "v3",
                builderSpec: "SPEC"
            };

            // @ts-expect-error
            getBuilderMock.mockReturnValue(builderSpec);

            writeFileSync(
                serviceDockerComposeFile,
                stringify(initialServiceDefinition),
                {
                    flag: "w"
                }
            );

            const service: Service = {
                name: "service-one",
                module: "module-one",
                source: serviceDockerComposeFile,
                repository: null,
                dependsOn: [],
                builder: "node",
                metadata: {}
            };

            const generatedDevDockerCompSpec: DockerComposeSpec = generateServiceSpec(service);
            generatedDevDockerCompSpec.services[service.name].labels = [
                ...generatedDevDockerCompSpec.services[service.name].labels,
                "test.output=true"
            ];

            developmentDockerComposeSpecFactoryMock.create.mockReturnValue(
                generatedDevDockerCompSpec
            );

            dockerComposeFileGenerator.generateDevelopmentServiceDockerComposeFile(service, undefined);

            expect(developmentDockerComposeSpecFactoryMock.create).toHaveBeenCalledWith(
                initialServiceDefinition,
                service
            );

            expect(DevelopmentDockerComposeFactory).toHaveBeenCalledWith(
                builderSpec, resolve(tempDir)
            );
        });

        it("writes out generated docker compose", () => {
            const initialServiceDefinition = parse(readFileSync(serviceDockerComposeFile).toString("utf8"));

            initialServiceDefinition.services["service-one"].labels = [
                ...(initialServiceDefinition.services["service-one"].labels),
                "chs.local.builder=node"
            ];

            const builderSpec = {
                name: "node",
                version: "v3",
                builderSpec: "SPEC"
            };

            // @ts-expect-error
            getBuilderMock.mockReturnValue(builderSpec);

            writeFileSync(
                serviceDockerComposeFile,
                stringify(initialServiceDefinition),
                {
                    flag: "w"
                }
            );

            const service: Service = {
                name: "service-one",
                module: "module-one",
                source: serviceDockerComposeFile,
                repository: null,
                dependsOn: [],
                builder: "node",
                metadata: {}
            };

            const generatedDevDockerCompSpec: DockerComposeSpec = { ...initialServiceDefinition };
            generatedDevDockerCompSpec.services[service.name].labels = [
                ...generatedDevDockerCompSpec.services[service.name].labels,
                "generated=true"
            ];

            developmentDockerComposeSpecFactoryMock.create.mockReturnValue(
                generatedDevDockerCompSpec
            );

            dockerComposeFileGenerator.generateDevelopmentServiceDockerComposeFile(service, undefined);

            const generatedDockerComposeFile = join(tempDir, "local/service-one/docker-compose.yaml");

            expect(existsSync(generatedDockerComposeFile)).toBe(true);

            const generatedDockerCompose = parse(readFileSync(generatedDockerComposeFile).toString("utf8"));
            expect(generatedDockerCompose).toEqual(
                generatedDevDockerCompSpec
            );
        });

    });

    describe("generateExclusionServiceDockerComposeFile ", () => {

        it("correctly excludes services", () => {
            const mockGenerateDockerComposeFileForIncludedServices = jest
                .spyOn(exclusionFactory as any, "generateDockerComposeFileForExclusionRunnableServices")
                .mockImplementation(() => {});

            const mockGenerateDevelopmentServiceDockerComposeFile = jest
                .spyOn(dockerComposeFileGenerator as any, "generateDevelopmentServiceDockerComposeFile")
                .mockImplementation(() => { });

            const generateExclusionDockerComposeFilesMock = jest
                .spyOn(dockerComposeFileGenerator as any, "generateExclusionDockerComposeFiles")
                .mockImplementation(() => { });

            dockerComposeFileGenerator.generateExclusionDockerComposeFiles(
                services, ["service-five", "service-six", "service-seven"]
            );
            expect(generateExclusionDockerComposeFilesMock).toHaveBeenCalledWith(
                services, ["service-five", "service-six", "service-seven"]
            );

        });
    });

    describe("generateExclusionServiceDockerComposeFile ", () => {
        let mockServices: (Service & {
      liveUpdate: boolean;
    })[] = [
        {
            name: "service-one",
            module: "module-one",
            source: "services/modules/module-one/service-one.docker-compose.yaml",
            dependsOn: [],
            builder: "java",
            metadata: {
                ingressRoute: "Path('One')"
            },
            repository: null,
            liveUpdate: false
        },
        {
            name: "service-two",
            module: "module-one",
            source: "services/modules/module-one/service-two.docker-compose.yaml",
            dependsOn: [],
            builder: "node",
            metadata: {
                ingressRoute: "Path(\"two\")"
            },
            repository: null,
            liveUpdate: false
        },
        {
            name: "service-three",
            module: "module-one",
            source: "services/modules/module-two/service-three.docker-compose.yaml",
            dependsOn: [],
            builder: "repository",
            metadata: {},
            repository: null,
            liveUpdate: false
        }
    ];
        const excludedService = ["service-one"];

        beforeEach(() => {
            let serviceDockerComposeFile: string;
            mockServices = mockServices.map((service) => {
                serviceDockerComposeFile = join(
                    moduleDir,
                    `${service.name}.docker-compose.yaml`
                );

                copyFileSync(
                    join(
                        process.cwd(),
                        "test/data/docker-compose-file-generator/service.docker-compose.yaml"
                    ),
                    serviceDockerComposeFile
                );
                return {
                    ...service,
                    source: `${moduleDir}/${service.name}.docker-compose.yaml`
                };
            });
        });

        it("correctly calls the excluded functionality", () => {
            const generateExclusionDockerComposeFilesMock = jest
                .spyOn(
          dockerComposeFileGenerator as any,
          "generateExclusionDockerComposeFiles"
                )
                .mockImplementation(() => {});

            dockerComposeFileGenerator.generateExclusionDockerComposeFiles(
                mockServices,
                excludedService
            );
            expect(generateExclusionDockerComposeFilesMock).toHaveBeenCalledWith(
                mockServices,
                excludedService
            );
        });

        it("correctly generates docker compose file with exclusions", () => {
            dockerComposeFileGenerator.generateExclusionDockerComposeFiles(
                mockServices,
                excludedService
            );

            const dockerComposeOutputFile = join(tempDir, "docker-compose.yaml");

            expect(existsSync(dockerComposeOutputFile)).toBe(true);

            const dockerComposeOutput = parse(
                readFileSync(dockerComposeOutputFile).toString("utf8")
            );

            const runnableServices = [mockServices[1], mockServices[2]];
            dockerComposeOutput.include = dockerComposeOutput.include.map(
                (entry) => (typeof entry === "string" ? entry : entry.path[0]).split(tempDir)[1]
            );

            runnableServices.forEach((service) => {
                dockerComposeOutput.services["ingress-proxy"].depends_on[service.name] =
          {
              condition: "service_started",
              restart: true
          };
            });

            expect(dockerComposeOutput).toMatchSnapshot();
        });
    });

});
