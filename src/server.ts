// The MCP server. A client starts it with `node src/server.ts` and talks to it over stdin and stdout, so
// nothing else may write to stdout.
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type ProgressToken,
  type ServerNotification,
  type Tool,
  type ToolAnnotations,
} from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { flowAssets } from './assets.ts';
import { stopBrowser } from './browser.ts';
import { loadConfig, type FlowConfig } from './config.ts';
import { fileName, flowDownload, folderPath } from './download.ts';
import { flowProjectCreate, flowProjects, projectName } from './projects.ts';
import { flowGenerate } from './generate.ts';
import { flowModels } from './models.ts';
import { flowQuote, requireComposable } from './quote.ts';
import { flowStatus } from './status.ts';
import { projectPage } from './tab.ts';
import { withTab, type Call, type ProgressReport } from './tab-lock.ts';
import { abortUploads, flowUpload } from './running-uploads.ts';
import { filePath } from './upload.ts';
import { flowWait } from './wait.ts';

type FlowTool<Input extends z.ZodObject = z.ZodObject> = {
  description: string;
  /** Hints for the client, such as whether it asks the user first. Every tool states all four. */
  annotations: ToolAnnotations;
  input: Input;
  run: (cfg: FlowConfig, args: z.output<Input>, call: Call) => Promise<object>;
};

/** Changes nothing. Every tool goes through it, so the typecheck compares its `run` with its `input`. */
const tool = <Input extends z.ZodObject>(definition: FlowTool<Input>) => definition as FlowTool;

/**
 * For a tool that has the tab to itself from its start to its end. `check` finds what is wrong in the arguments whatever
 * Flow shows, so such a call fails at once, and doesn't wait for the tab or start the browser.
 */
const inTurn =
  <Args>(run: (cfg: FlowConfig, args: Args) => Promise<object>, check?: (args: Args) => void) =>
  async (cfg: FlowConfig, args: Args, { turn }: Call) => {
    check?.(args);
    return turn(() => run(cfg, args));
  };

/** What Flow can be set to changes, so the page decides whether it has this one. */
const setting = z.string().trim().min(1);

// Arguments that several tools take
const project = z.string().describe('The id of the project, from flow_projects');
const type = z.enum(['image', 'video']).describe('What to make: image or video');
const length = z.int().positive().describe('The length of a video in seconds. Only for a new video: leave it out with a video in references');
const start_frame = z.string().describe('Only for a video: the media_id of a picture in the project that the video begins with');
const end_frame = z
  .string()
  .describe(
    'Only for a video with start_frame: the media_id of a picture in the project that the video ends with, so Flow makes the video between the two. ' +
      'It can be the same picture as start_frame. Some lengths have no last frame: flow_models lists those that do',
  );
/** The model is the user's choice, as it decides the look and the price. */
const CHOOSE_MODEL = 'Never choose it yourself: unless the user named one, show them flow_models and ask';
const references = z
  .array(z.string())
  .min(1)
  .describe(
    'The media_ids of finished pictures in this project, for an image or a video, such as a person and a product that must stay the ' +
      'same. Cannot be used with start_frame. Point at one in ' +
      'the prompt of flow_generate: {{1}} is the first of them. A position in words, such as "image 2", works only for an image. For a ' +
      'video it is not safe: the wrong picture can be used. A pointer changes the order in which Flow gets the pictures, so never mix the ' +
      'two in one prompt. With type video, one of them can be a finished video. Flow then always edits that video, and uses the pictures for ' +
      'it. {{n}} counts the video too, but a pointer to it is an error: describe it in words',
  );
const voices = z
  .array(setting)
  .min(1)
  .describe(
    "Only for a video with references: the names of Flow's voices for the people who speak in it, such as Charon, each once. Upper and lower " +
      'case are the same. Point at one in the prompt of flow_generate with its name: {{Charon}}. A name that Flow does not have is an error that lists all of ' +
      'them, with what Flow says about each, so ask flow_quote with a made-up name, and any picture in references, to see them. Cannot be used for an image or with start_frame. ' +
      'A person speaks with the voice also when it does not fit how they look, so choose one that does',
  );
const video_start = z
  .number()
  .nonnegative()
  .describe('Only with a finished video in references: the second of that video where the edit begins, also with a fraction, such as 2.5. Left out: its start');
const video_end = z
  .number()
  .nonnegative()
  .describe(
    'Only with a finished video in references: the second of that video where the edit ends, also with a fraction. Left out: its end. ' +
      'The result has only the seconds from video_start to here',
  );
const count = z.int().positive().describe('How many outputs. The price is that of all of them together');

/**
 * Only reads, from Flow or this computer. The other three hints matter only for a tool that changes something, and are
 * given for clients that read them all the same: a repeat changes nothing, and Flow is outside this computer.
 */
const READS: ToolAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };

const tools: Record<string, FlowTool> = {
  flow_status: tool({
    description:
      'Checks that Google Flow can be used, and starts its browser if it is not running. Returns the browser ' +
      'state, the signed-in Google account, the balance of Google Flow credits (credits) and when it resets: ' +
      "credits_reset is the date and time, credits_reset_text is Flow's own text, which has no year. " +
      'top_up_credits is there only when Flow shows bought credits, which it uses after the others. ' +
      "video_rights_accepted says whether Flow's form about the rights to uploaded videos was accepted for good in this browser. " +
      'Spends no credits.',
    annotations: READS,
    input: z.strictObject({}),
    run: inTurn(flowStatus),
  }),
  flow_projects: tool({
    description:
      'Lists the projects on the home page of the signed-in Google Flow account, all of them, with their ids and names. ' +
      'Spends no credits.',
    annotations: READS,
    input: z.strictObject({}),
    run: inTurn(flowProjects),
  }),
  flow_project_create: tool({
    description:
      'Makes a new, empty Google Flow project and returns its id and name. No tool can delete a project, so make one ' +
      'only when it is needed. Refuses a name that a project already has, and gives the id of that project. After a ' +
      'timeout or an unclear error, wait a minute and look at flow_projects before you ask for the same name again: ' +
      'Flow may still finish the first request. Spends no credits.',
    // Not idempotent: Flow can still finish a request after a timeout, and a repeat then makes a second project
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    input: z.strictObject({
      name: projectName.describe('The name of the new project: one line of at most 400 characters, which no project of the account has yet'),
    }),
    run: inTurn(flowProjectCreate),
  }),
  flow_assets: tool({
    description:
      'Lists every item in a Google Flow project, the newest first. project is the id of the project, from ' +
      'flow_projects. Each item has a media_id, a type (image, video, voice, scene, collection, character, text_tile, ' +
      'or unknown), a title and a state: success, pending or scheduled while Flow still works on it, failed or canceled. ' +
      'Only media have a media_id and a state. Items in a collection are listed. Not listed: the trash, media inside a ' +
      'scene or a character, and older or upscaled versions of an item. Spends no credits.',
    annotations: READS,
    input: z.strictObject({ project }),
    run: inTurn(flowAssets, ({ project }) => projectPage(project)),
  }),
  flow_download: tool({
    description:
      'Saves one image or video of a Google Flow project as a file, in the original size that Flow keeps. project is the ' +
      'id of the project and media_id the id of the item, both as flow_assets takes and lists them. folder is a full path, ' +
      'or one that starts with ~/, and is made when it is missing. name is the whole file name with its ending; without it ' +
      'the name is made from the title and the media id. A file that exists is an error, unless overwrite is true. Returns ' +
      'the path of the file, its duration in seconds (videos), width, height and codecs, and the prompt and model that ' +
      'made it, which are null for an upload. A pointer such as {{1}} comes back as the title of its picture, so write the pointers ' +
      'again before you use that prompt once more. credits_spent is what this one output has cost, unknown when that is not settled, and ' +
      'null for what flow_generate did not make. Several downloads can run at the same time, but ' +
      'start at most 10 at once: each needs about 4 s of the one Flow tab. Spends no credits.',
    // Destructive: with overwrite, it replaces a file on this computer
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    input: z.strictObject({
      project,
      media_id: z.string().describe('The id of the image or video, from flow_assets'),
      folder: folderPath.describe('The folder for the file: a full path, or one that starts with ~/. It is made when it is missing'),
      name: fileName
        .optional()
        .describe('The whole file name with its ending, such as shot-1.mp4. Without it, the name is made from the title and the media id'),
      overwrite: z.boolean().optional().describe('true replaces a file of that name. Without it, such a file is an error'),
    }),
    run: flowDownload,
  }),
  flow_upload: tool({
    description:
      'Puts a picture or a video from this computer into a Google Flow project and returns its media_id. file is a full path, or ' +
      'one that starts with ~/ (png, jpg, webp, gif, heic, heif, mp4, m4v, mov, 3gp, avi). Its title in Flow is the name of the ' +
      'file with 8 characters that belong to its content. When the project has that item already, nothing is uploaded and uploaded ' +
      'is false, so a call can be repeated. Flow takes pictures up to 20 MB and ' +
      'videos up to 100 MB. There is no time limit: an upload that takes longer than a call runs on. ' +
      'Its state is then uploading (with the size, percent_sent, which Flow gives for videos only, and seconds_left), looking (for up to a minute, for an earlier upload that Flow can have) or waiting (waiting_for says who has the tab). Call ' +
      'again with the same project and file until there is a media_id, also to see an error. When ask_user is there, tell the ' +
      'user what it says and ask: then call with decision continue or abort, which counts only as the answer to that question or to stop. Meanwhile the upload goes on. It has the one Flow tab, so other tools wait for it, and ' +
      'fail after 30 s. An upload ends with this session. After abort the state is aborted; uploaded is unknown when Flow can have the file all the same, and a later call then looks for it first. ' +
      'state is pending while Flow still works on a video. Flow keeps its own copy of a picture, as a JPEG. Before the first ' +
      'video Flow shows a form: the user must have the rights to what is uploaded, also for minors in it, and must not ' +
      'deceive, harass or harm with it. The tool accepts that form for good, so upload only what the user has the rights to. ' +
      'rights_form is accepted when the form came in this upload, or not shown; flow_status has video_rights_accepted. Spends no credits.',
    // Idempotent: a repeat finds the item by its content and uploads nothing
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    input: z.strictObject({
      project,
      file: filePath.describe(
        'The picture or video on this computer: a full path, or one that starts with ~/ (png, jpg, webp, gif, heic, heif, mp4, m4v, mov, 3gp, avi)',
      ),
      decision: z
        .enum(['continue', 'abort'])
        .optional()
        .describe('continue answers ask_user and lets the upload go on, and counts only after ask_user. abort stops the running upload'),
    }),
    run: flowUpload,
  }),
  flow_models: tool({
    description:
      'Lists the models that Google Flow offers this account for images and videos, from Flow\'s own price list, so that the user can ' +
      'choose one. For each model, modes says what it can be given: prompt (text alone), start_frame, start_frame+end_frame and references ' +
      '(with the most pictures and voices), with the credits of one output: for a video by resolution and length, for an image one number. ' +
      'edits_video says whether it is the model that edits a video in references. Show this to the user and ask which model to use ' +
      'before the first flow_quote or flow_generate of a piece of work, unless they named one. project is any project of the account, ' +
      'from flow_projects. Spends no credits.',
    annotations: READS,
    input: z.strictObject({ project }),
    run: inTurn(flowModels, ({ project }) => projectPage(project)),
  }),
  flow_quote: tool({
    description:
      "Gives Google Flow's exact price of a planned generation, and generates nothing. project is the id of the project, " +
      'from flow_projects, type is image or video, and count is the number of outputs. total_credits is the price of all ' +
      'outputs together: never multiply it by count. start_frame and end_frame make a video from one picture to another. With a finished video in references, Flow edits that video. The answer then has edit: true, ' +
      'the model that edits, the length of the edit in whole seconds (rounded down), and video_start and video_end, the seconds that Flow ' +
      'takes. Leave length out then, and model too, or give the one that edits. A video that is longer than Flow can edit needs video_start ' +
      'and video_end. Too many pictures or voices for the model, or seconds that are too few or too many, are an error with the limit. ' +
      'What you leave out stays as Flow has it now, which a person can ' +
      'have changed, or becomes what Flow picks for the rest, so give all of it when the price matters. The answer has every setting as Flow shows it. Something ' +
      'that Flow does not offer is an error that lists what it offers. The settings that Flow had before are put back: ' +
      'settings_restored says whether that worked. Spends no credits.',
    annotations: READS,
    input: z.strictObject({
      project,
      type,
      model: setting
        .optional()
        .describe(
          `The model that the user chose, as Flow names it, such as Omni 1.2 Flash (video) or Nano Banana 3 (image). ${CHOOSE_MODEL}. Left out: as Flow has it now, or the one that edits when references has a video`,
        ),
      ratio: setting.optional().describe('The aspect ratio, such as 9:16. Left out: as Flow has it now'),
      resolution: setting.optional().describe('Such as 720p (video) or 2k (image). Left out: as Flow has it now'),
      length: length.optional(),
      start_frame: start_frame.optional(),
      end_frame: end_frame.optional(),
      references: references.optional(),
      voices: voices.optional(),
      video_start: video_start.optional(),
      video_end: video_end.optional(),
      count,
    }),
    run: inTurn(flowQuote, requireComposable),
  }),
  flow_generate: tool({
    description:
      'Starts one generation in Google Flow, and answers as soon as Flow has taken it, before the images or videos are ready. ' +
      'THIS CAN SPEND CREDITS: max_credits is the most that the whole call may cost, for all outputs together. Above it, or ' +
      'when anything in Flow is not as asked, nothing is started. 0 allows only what is free. key is a name that you choose ' +
      'for this one generation. A call with a key that was used before never starts anything: it answers like flow_wait, with ' +
      'what became of the first call. So after a timeout or an error, call again with the same key and the same arguments. A new ' +
      'key can pay a second time: use one only for a new generation, or when credits_spent is 0 and the state is refused or failed. ' +
      'The model decides the look and the price, so it is the user\'s choice: unless they named one, show them flow_models and ask before the first quote. ' +
      'The other arguments are those of flow_quote. resolution and length are needed ' +
      'whenever Flow has them for the model. With a finished video in references, Flow makes no new video from the prompt: it always edits that ' +
      'one, all of it or the part from video_start to video_end. The edit is a new item with only those seconds, and the first video stays as it was. Pictures can go with it, but no second video, no ' +
      'start_frame and no length, and model must be the one that edits. The answer then has edit, video_start and video_end. ' +
      'prompt says with {{1}} what the first of references is for, and with {{Charon}} who speaks with that voice. ' +
      'Returns job, state (submitted, refused or unknown), the media_ids of the outputs, ' +
      'the price, and the credits before and after. credits_spent is unknown when the balance does not settle it. flow_wait waits for the outputs.',
    // Destructive: it spends credits, which no tool gives back. Idempotent: a key that was used before starts nothing
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    input: z.strictObject({
      project,
      prompt: z
        .string()
        .refine((text) => text.trim() !== '', 'The prompt is empty')
        .describe(
          'What to make. {{1}} points at the first of references, {{2}} at the second, such as "the woman of {{1}} holds the bag of ' +
            '{{2}}", also more than once: Flow gets a mention of that ' +
            'picture there. A pointer to a video is an error: describe the video in words, such as "the video". The number has no spaces ' +
            'or leading zero. {{Charon}} points at the voice Charon, which must be in voices, such as: the man says "Hello" with the voice of {{Charon}}. {{ for anything else is an error, also without references, and nothing is started. The rest is sent as it is, at most with a space more next to a mention',
        ),
      type,
      model: setting.describe(`The model that the user chose, as Flow names it, such as Omni 1.2 Flash (video) or Nano Banana 3 (image). ${CHOOSE_MODEL}`),
      ratio: setting.describe('The aspect ratio, such as 9:16'),
      resolution: setting.optional().describe('Such as 720p (video) or 2k (image). Needed whenever Flow has it for the model'),
      length: length.optional().describe('The length of a new video in seconds. Needed whenever Flow has it for the model. Leave it out with a video in references'),
      start_frame: start_frame.optional(),
      end_frame: end_frame.optional(),
      references: references.optional(),
      voices: voices.optional(),
      video_start: video_start.optional(),
      video_end: video_end.optional(),
      count,
      max_credits: z
        .int()
        .nonnegative()
        .describe('The most credits that the whole call may spend, for all outputs together. Above it, nothing is started. 0 allows only what is free'),
      key: z
        .string()
        .trim()
        .min(1)
        .max(200)
        .describe('A name that you choose for this one generation. A key that was used before starts nothing, and answers with what became of that call'),
    }),
    run: flowGenerate,
  }),
  flow_wait: tool({
    description:
      'Waits until generations of flow_generate are finished. jobs are the job ids that flow_generate gave, also from an earlier ' +
      'session. Returns when all of them are settled, or after at most 50 s: while all_settled is false, call again with the jobs ' +
      'that are working or unknown. state of a job is working, done (media_ids has all outputs, for flow_download), failed ' +
      '(nothing more will come: media_ids has the outputs that are finished all the same, failed the others, missing how many the ' +
      'project does not have), unknown (the answer to the click was lost, and the project has nothing of it yet) or lost (still ' +
      'nothing after 15 minutes). problem says why the server could not look at a job in this call. Never starts anything. Other ' +
      'calls, also flow_generate, can run during the wait, but not flow_stop: the wait would start the browser again. Spends no ' +
      'credits. credits_spent of a job is what its click has spent, or unknown.',
    annotations: READS,
    input: z.strictObject({
      jobs: z
        .array(z.string().trim().min(1))
        .min(1)
        .max(50)
        .describe('The job ids that flow_generate gave, also in an earlier session: those that are still working or unknown'),
    }),
    run: flowWait,
  }),
  flow_stop: tool({
    description:
      "Closes Google Flow's browser, after the calls that came before this one. Call it when the work with Flow is " +
      'done. Returns the browser state: stopped, or not-running when there was nothing to close. The Google account ' +
      'stays signed in, and the next call of another tool starts the browser again. Spends no credits.',
    // Closes only a program on this computer, and the next call starts it again
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    input: z.strictObject({}),
    run: inTurn(async (cfg) => ({ browser: await stopBrowser(cfg) })),
  }),
};

async function call(cfg: FlowConfig, name: string, args: unknown, signal: AbortSignal, progress?: ProgressReport): Promise<object> {
  if (!Object.hasOwn(tools, name))
    throw new Error(`There is no tool ${name}. The tools are: ${Object.keys(tools).join(', ')}`);
  const { input, run } = tools[name];
  const parsed = input.safeParse(args);
  if (!parsed.success) throw new Error(`Wrong arguments for ${name}: ${z.prettifyError(parsed.error)}`);
  return run(cfg, parsed.data, { turn: (work, options) => withTab(cfg, name, work, { signal, ...options }), signal, progress });
}

/** Progress notifications for one call, or nothing when the client sent no progress token. */
function reporter(token: ProgressToken | undefined, notify: (notification: ServerNotification) => Promise<void>): ProgressReport | undefined {
  if (token === undefined) return undefined;
  let last = -Infinity;
  return (update) => {
    if (update.progress <= last) return; // MCP: the number grows with each notification
    last = update.progress;
    // Sent at once, so it comes before the answer. A client that is gone must not end the call
    try {
      notify({ method: 'notifications/progress', params: { progressToken: token, ...update } }).catch(() => {});
    } catch {}
  };
}

async function start(cfg: FlowConfig): Promise<void> {
  // Not the SDK's McpServer: that answers an unknown tool or a wrong argument by itself, without the names of the
  // real tools and without the line about credits.
  const server = new Server({ name: 'flow-mcp', version: '0.1.0' }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: Object.entries(tools).map(([name, { description, annotations, input }]) => ({
      name,
      description,
      inputSchema: z.toJSONSchema(input) as Tool['inputSchema'],
      annotations,
    })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal, _meta, sendNotification }) => {
    try {
      const result = await call(cfg, params.name, params.arguments ?? {}, signal, reporter(_meta?.progressToken, sendNotification));
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
    } catch (err) {
      // True for each error: flow_generate gives one only when this call clicked nothing
      const text = `${(err as Error).message}\nThis call spent no credits.`;
      return { content: [{ type: 'text', text }], isError: true };
    }
  });
  await server.connect(new StdioServerTransport());
  // The SDK doesn't notice that the client is gone. Closing the server cancels the calls that still wait for the
  // tab. The one that has the tab finishes its work, its answer is dropped, and then the process ends by itself.
  const close = () => {
    abortUploads();
    void server.close();
  };
  process.stdin.once('end', close);
  // Some clients only send a signal. A second one ends the process at once
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.once(signal, () => (close(), process.stdin.destroy()));
  process.stdout.on('error', close);
}

try {
  await start(loadConfig());
} catch (err) {
  console.error(`error: ${(err as Error).message}`);
  process.exit(1);
}
