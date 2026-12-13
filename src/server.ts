// The MCP server. A client starts it with `node src/server.ts` and talks to it over stdin and stdout, so
// nothing else may write to stdout.
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { flowAssets } from './assets.ts';
import { stopBrowser } from './browser.ts';
import { loadConfig, type FlowConfig } from './config.ts';
import { fileName, flowDownload, folderPath } from './download.ts';
import { flowProjectCreate, flowProjects, projectName } from './projects.ts';
import { flowGenerate } from './generate.ts';
import { flowQuote } from './quote.ts';
import { flowStatus } from './status.ts';
import { withTab, type Call } from './tab-lock.ts';
import { abortUploads, flowUpload } from './running-uploads.ts';
import { filePath } from './upload.ts';
import { flowWait } from './wait.ts';

type FlowTool<Input extends z.ZodObject = z.ZodObject> = {
  description: string;
  input: Input;
  run: (cfg: FlowConfig, args: z.output<Input>, call: Call) => Promise<object>;
};

/** Changes nothing. Every tool goes through it, so the typecheck compares its `run` with its `input`. */
const tool = <Input extends z.ZodObject>(definition: FlowTool<Input>) => definition as FlowTool;

/** For a tool that has the tab to itself from its start to its end. */
const inTurn =
  <Args>(run: (cfg: FlowConfig, args: Args) => Promise<object>) =>
  (cfg: FlowConfig, args: Args, { turn }: Call) =>
    turn(() => run(cfg, args));

/** What Flow can be set to changes, so the page decides whether it has this one. */
const setting = z.string().trim().min(1);

const tools: Record<string, FlowTool> = {
  flow_status: tool({
    description:
      'Checks that Google Flow can be used, and starts its browser if it is not running. Returns the browser ' +
      'state, the signed-in Google account, the balance of Google Flow credits (credits) and when it resets: ' +
      "credits_reset is the date and time, credits_reset_text is Flow's own text, which has no year. " +
      'top_up_credits is there only when Flow shows bought credits, which it uses after the others. ' +
      "video_rights_accepted says whether Flow's form about the rights to uploaded videos was accepted for good in this browser. " +
      'Spends no credits.',
    input: z.strictObject({}),
    run: inTurn(flowStatus),
  }),
  flow_projects: tool({
    description:
      'Lists the projects on the home page of the signed-in Google Flow account, all of them, with their ids and names. ' +
      'Spends no credits.',
    input: z.strictObject({}),
    run: inTurn(flowProjects),
  }),
  flow_project_create: tool({
    description:
      'Makes a new, empty Google Flow project and returns its id and name. No tool can delete a project, so make one ' +
      'only when it is needed. Refuses a name that a project already has, and gives the id of that project. After a ' +
      'timeout or an unclear error, wait a minute and look at flow_projects before you ask for the same name again: ' +
      'Flow may still finish the first request. Spends no credits.',
    input: z.strictObject({ name: projectName }),
    run: inTurn(flowProjectCreate),
  }),
  flow_assets: tool({
    description:
      'Lists every item in a Google Flow project, the newest first. project is the id of the project, from ' +
      'flow_projects. Each item has a media_id, a type (image, video, voice, scene, collection, character, text_tile, ' +
      'or unknown), a title and a state: success, pending or scheduled while Flow still works on it, failed or canceled. ' +
      'Only media have a media_id and a state. Items in a collection are listed. Not listed: the trash, media inside a ' +
      'scene or a character, and older or upscaled versions of an item. Spends no credits.',
    input: z.strictObject({ project: z.string() }),
    run: inTurn(flowAssets),
  }),
  flow_download: tool({
    description:
      'Saves one image or video of a Google Flow project as a file, in the original size that Flow keeps. project is the ' +
      'id of the project and media_id the id of the item, both as flow_assets takes and lists them. folder is a full path, ' +
      'or one that starts with ~/, and is made when it is missing. name is the whole file name with its ending; without it ' +
      'the name is made from the title and the media id. A file that exists is an error, unless overwrite is true. Returns ' +
      'the path of the file, its duration in seconds (videos), width, height and codecs, and the prompt and model that ' +
      'made it, which are null for an upload. credits_spent is what this one output has cost, unknown when that is not settled, and ' +
      'null for what flow_generate did not make. Several downloads can run at the same time, but ' +
      'start at most 10 at once: each needs about 4 s of the one Flow tab. Spends no credits.',
    input: z.strictObject({
      project: z.string(),
      media_id: z.string(),
      folder: folderPath,
      name: fileName.optional(),
      overwrite: z.boolean().optional(),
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
    input: z.strictObject({ project: z.string(), file: filePath, decision: z.enum(['continue', 'abort']).optional() }),
    run: flowUpload,
  }),
  flow_quote: tool({
    description:
      "Gives Google Flow's exact price of a planned generation, and generates nothing. project is the id of the project, " +
      'from flow_projects, type is image or video, and count is the number of outputs. total_credits is the price of all ' +
      'outputs together: never multiply it by count. start_frame, for a video only, is the media_id of a picture in the project that the ' +
      'video begins with. references, for an image only, are the media_ids of pictures in the project that the image is made after, such as a ' +
      'person and a product that must stay the same: say in the prompt what to take from which one, in their order. model is the name that Flow shows, such as ' +
      'Omni 1.2 Flash (video) or Nano Banana 3 (image); ratio is such as 9:16; resolution such as 720p (video) or 2k ' +
      '(image); length is in seconds, for a video only. What you leave out stays as Flow has it now, which a person can ' +
      'have changed, or becomes what Flow picks for the rest, so give all of it when the price matters. The answer has every setting as Flow shows it. Something ' +
      'that Flow does not offer is an error that lists what it offers. The settings that Flow had before are put back: ' +
      'settings_restored says whether that worked. Spends no credits.',
    input: z.strictObject({
      project: z.string(),
      type: z.enum(['image', 'video']),
      model: setting.optional(),
      ratio: setting.optional(),
      resolution: setting.optional(),
      length: z.int().positive().optional(),
      start_frame: z.string().optional(),
      references: z.array(z.string()).min(1).optional(),
      count: z.int().positive(),
    }),
    run: inTurn(flowQuote),
  }),
  flow_generate: tool({
    description:
      'Starts one generation in Google Flow, and answers as soon as Flow has taken it, before the images or videos are ready. ' +
      'THIS CAN SPEND CREDITS: max_credits is the most that the whole call may cost, for all outputs together. Above it, or ' +
      'when anything in Flow is not as asked, nothing is started. 0 allows only what is free. key is a name that you choose ' +
      'for this one generation. A call with a key that was used before never starts anything: it answers like flow_wait, with ' +
      'what became of the first call. So after a timeout or an error, call again with the same key and the same arguments. A new ' +
      'key can pay a second time: use one only for a new generation, or when credits_spent is 0 and the state is refused or failed. ' +
      'The other arguments are those of flow_quote. resolution and length are needed ' +
      'whenever Flow has them for the model. prompt is sent as it is. Returns job, state (submitted, refused or unknown), the media_ids of the outputs, ' +
      'the price, and the credits before and after. credits_spent is unknown when the balance does not settle it. flow_wait waits for the outputs.',
    input: z.strictObject({
      project: z.string(),
      prompt: z.string().refine((text) => text.trim() !== '', 'The prompt is empty'),
      type: z.enum(['image', 'video']),
      model: setting,
      ratio: setting,
      resolution: setting.optional(),
      length: z.int().positive().optional(),
      start_frame: z.string().optional(),
      references: z.array(z.string()).min(1).optional(),
      count: z.int().positive(),
      max_credits: z.int().nonnegative(),
      key: z.string().trim().min(1).max(200),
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
    input: z.strictObject({ jobs: z.array(z.string().trim().min(1)).min(1).max(50) }),
    run: flowWait,
  }),
  flow_stop: tool({
    description:
      "Closes Google Flow's browser, after the calls that came before this one. Call it when the work with Flow is " +
      'done. Returns the browser state: stopped, or not-running when there was nothing to close. The Google account ' +
      'stays signed in, and the next call of another tool starts the browser again. Spends no credits.',
    input: z.strictObject({}),
    run: inTurn(async (cfg) => ({ browser: await stopBrowser(cfg) })),
  }),
};

async function call(cfg: FlowConfig, name: string, args: unknown, signal: AbortSignal): Promise<object> {
  if (!Object.hasOwn(tools, name))
    throw new Error(`There is no tool ${name}. The tools are: ${Object.keys(tools).join(', ')}`);
  const { input, run } = tools[name];
  const parsed = input.safeParse(args);
  if (!parsed.success) throw new Error(`Wrong arguments for ${name}: ${z.prettifyError(parsed.error)}`);
  return run(cfg, parsed.data, { turn: (work, options) => withTab(cfg, name, work, { signal, ...options }), signal });
}

async function start(cfg: FlowConfig): Promise<void> {
  // Not the SDK's McpServer: that answers an unknown tool or a wrong argument by itself, without the names of the
  // real tools and without the line about credits.
  const server = new Server({ name: 'flow-mcp', version: '0.1.0' }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: Object.entries(tools).map(([name, { description, input }]) => ({
      name,
      description,
      inputSchema: z.toJSONSchema(input) as Tool['inputSchema'],
    })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
    try {
      const result = await call(cfg, params.name, params.arguments ?? {}, signal);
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
