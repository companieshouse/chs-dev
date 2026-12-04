/**
 * Constant values for chs-dev projects
 */
export const CONSTANTS = {
    /**
     * The initial Docker Compose Spec which forms the basis of the generated
     * Docker Compose specification defining the environment
     */
    BASE_DOCKER_COMPOSE_FILE: "services/infrastructure/docker-compose.yaml",

    /**
     * The otel Docker Compose Spec
     */
    OTEL_DOCKER_COMPOSE_FILE: "services/infrastructure/open-telemetry/open-telemetry.docker-compose.yaml",

    /**
     * Folder, at the root of a service's repository, holding its config
     */
    SERVICE_CONFIG_DIRECTORY: "service-config",

    /**
     * Template (within the service config folder) of the env injected in the
     * container of the service
     */
    SERVICE_ENV_TEMPLATE: "service.env",

    /**
     * File (within the service config folder) with the local values used to
     * interpolate the template
     */
    SERVICE_LOCAL_VARS: "profiles/local/service.vars",

    /**
     * Names of the env files, at the root of the project, shared by all the
     * services. Listed in order of increasing precedence
     */
    DEFAULT_COMPOSE_ENV_FILES: ["global.env", ".env"],

    /**
     * Folder, within the project, holding the secrets (literal VAR=value
     * files): global.env for all the services and <service>.env for each one
     */
    SECRETS_DIRECTORY: "local-secrets",
    SECRETS_GLOBAL_FILE: "global.env",

    /**
     * Folder, under ~/docker-chs-development, where the <service>.env files
     * with the secrets from AWS Parameter Store are written
     */
    LOCAL_SECRETS_DIRECTORY: "local-secrets",

    /**
     * Directory, within the project, for the generated compose files which
     * add the env files to the included services
     */
    ENV_OVERRIDES_DIRECTORY: "local/env-overrides",

    /**
     * Value for a boolean label to be considered true
     */
    BOOLEAN_LABEL_TRUE_VALUE: "true",

    /**
     * Default value for the number of hours between ecr login checks
     */
    DEFAULT_PERFORM_ECR_LOGIN_HOURS_THRESHOLD: 8,

    /**
     * The name of the custom shell initialisation script
     */
    SHELL_CUSTOM_INIT_SCRIPT: "custom-init.sh"
};

export default CONSTANTS;
