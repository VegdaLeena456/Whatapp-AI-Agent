import { config } from '../config/index.js';
import { getCurrentDatetime, isValidTimeZone } from '../utils/datetime.js';

export const currentDatetimeTool = {
  name: 'get_current_datetime',
  description:
    'Get the current date, time, weekday, and timezone. Use this when the user asks for the date/time or when you need the current time to calculate a reminder.',
  parameters: {
    type: 'OBJECT',
    properties: {
      timezone: {
        type: 'STRING',
        description:
          'Optional IANA timezone such as Asia/Kolkata. Defaults to the configured user timezone.',
      },
    },
  },
  validate(args) {
    const timezone = args?.timezone ? String(args.timezone).trim() : config.agent.timezone;
    if (!isValidTimeZone(timezone)) return { ok: false, error: `Unknown timezone: ${timezone}` };
    return { ok: true, value: { timezone } };
  },
  async execute({ timezone }) {
    return getCurrentDatetime(timezone);
  },
};
