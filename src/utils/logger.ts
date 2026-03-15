export enum LogLevel {
	INFO = 'INFO',
	WARN = 'WARN',
	ERROR = 'ERROR',
	DEBUG = 'DEBUG',
}

export class Logger {
	private context: string;

	constructor(context: string) {
		this.context = context;
	}

	private log(level: LogLevel, message: string, meta?: any) {
		const timestamp = new Date().toISOString();
		const base = `[${timestamp}] [${level}] [${this.context}] ${message}`;
		if (meta) {
			console.log(base, meta);
		} else {
			console.log(base);
		}
	}

	info(message: string, meta?: any) {
		this.log(LogLevel.INFO, message, meta);
	}

	warn(message: string, meta?: any) {
		this.log(LogLevel.WARN, message, meta);
	}

	error(message: string, meta?: any) {
		this.log(LogLevel.ERROR, message, meta);
	}

	debug(message: string, meta?: any) {
		this.log(LogLevel.DEBUG, message, meta);
	}
}
