import { Context, type Redacted } from 'effect';

export class ServerConfig extends Context.Tag('listr/ServerConfig')<
	ServerConfig,
	{ readonly filename: string; readonly appPassword: Redacted.Redacted }
>() {}
