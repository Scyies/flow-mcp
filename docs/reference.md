# Reference

What each tool does exactly, and what happens when something goes wrong. To get started, read the
[README](../README.md).

## Tools

| Tool | Arguments | What it returns |
|---|---|---|
| `flow_status` | none | `browser` (`started` or `already-running`), `account`, `credits` (Google Flow credits) as a number, `credits_reset` as a date with its time zone, and `credits_reset_text`, the same date as Flow writes it. `top_up_credits`, the bought credits, is there only when Flow shows them. `video_rights_accepted`: see Uploading. |
| `flow_projects` | none | `account`, and `projects`: every project that Flow shows on its home page, each with `id` and `name`. |
| `flow_project_create` | `name` | `account`, and the `id` and `name` of the new project. |
| `flow_assets` | `project`, an id from `flow_projects` | `account`, and `items`: everything in the project, the newest first, each with `media_id`, `type`, `title` and `state`. |
| `flow_download` | `project`, `media_id` from `flow_assets`, `folder`, and if you want `name` and `overwrite` | `account`, the `path` of the saved file, its `duration` in seconds, `width`, `height` and `codecs`, and the item's `media_id`, `prompt`, `model`, `project`, and `credits_spent` for what `flow_generate` made. |
| `flow_upload` | `project` and `file`, a picture or a video on this computer, and `decision` (`continue` or `abort`) when the user was asked | `account`, `project`, `media_id`, `type`, `title`, `state`, `uploaded` (`false` when the project had it already), and `rights_form`. While the upload still runs: `state`, `file`, `size`, `seconds`, `percent_sent`, `seconds_left`, and `ask_user` when the user has to decide. |
| `flow_models` | `project`, any project of the account | `account`, `plan`, and `models`: each model that has a price for this plan, with `type`, `model` (the name `flow_quote` takes), `modes` and `edits_video`. `modes` has `prompt`, `start_frame`, `start_frame+end_frame` and `references` for what the model takes, each with `credits` for one output: by resolution and length for a video, one number for an image. `references` also has `most_references`, and for a video `most_voices`. |
| `flow_quote` | `project`, `type` (`image` or `video`), `count`, and if you want `model`, `ratio`, `resolution`, `length` (seconds, for a video), `start_frame` and `end_frame` (for a video), `references` (pictures for an image or a video, and for a video also one video), `voices` (names of Flow's voices, for a video with references), and `video_start` and `video_end` (seconds, the part of that video to edit) | `account`, `project`, `total_credits` as a number, every setting as Flow shows it (`type`, `model`, `ratio`, `resolution`, `length`, `count`), what you gave of `start_frame`, `end_frame`, `references` and `voices`, and `settings_restored`. For an edit of a video also `edit`, `video_start` and `video_end`. |
| `flow_generate` | as for `flow_quote`, all of it, and `prompt`, `max_credits` and `key` | **Can spend credits.** Starts one generation and answers when Flow has taken it, before the media are ready: `job`, `state` (`submitted`, `refused` or `unknown`), `media_ids`, `total_credits`, `credits_before`, `credits_after`, `credits_spent`, the settings, and what you gave of `start_frame`, `end_frame`, `references` and `voices`. For an edit of a video also `edit`, `video_start` and `video_end`. |
| `flow_wait` | `jobs`, ids from `flow_generate` | `all_settled`, `account`, `credits_now`, and `jobs`: each with its `state` (`working`, `done`, `failed`, `unknown` or `lost`), the `media_ids` that are finished, and what failed or is missing. After at most 50 s, finished or not. |
| `flow_stop` | none | `browser`: `stopped`, or `not-running` when there was nothing to close. The profile stays signed in. |

`flow_stop` never starts the browser. Every other call:

1. Starts the browser if it is not running, also when it quit since the last call. It stays open afterwards,
   until `flow_stop`.
2. Loads the page it needs in the one open tab, whatever the tab shows, and leaves the tab on it. `flow_assets`,
   `flow_download`, `flow_quote`, `flow_generate`, `flow_wait` and `flow_upload` use the project's page, the others Flow's home page. What a person
   typed in the prompt box and did not send is gone then.
3. Checks the account. If nobody is signed in, the tool stops with "signed out, run setup". Every answer names
   the account it used. `flow_wait` and a repeated `flow_generate` also name the one that made the click.
4. Does its work.

**What a client can read without calling.** Every argument has a description in the tool's schema. Every tool states
the four MCP hints (`annotations`): `flow_status`, `flow_projects`, `flow_assets`, `flow_quote` and `flow_wait` only read.
`flow_generate` is destructive, because it spends credits, and idempotent, because a key that was used before starts
nothing. `flow_download` is destructive, because `overwrite` replaces a file. `flow_upload` is non-destructive and
idempotent, because a repeat finds the item by its content and uploads nothing. `flow_project_create` is not idempotent:
after a timeout, Flow can still finish the first request. `flow_stop` acts only on this computer.

**Progress.** A client that sends a progress token with its call gets MCP progress notifications from `flow_wait`, after
each round of looks (such as "1 of 2 jobs settled, 1 working"), and from `flow_upload`, when the upload's state or percent
moves and at least every 5 s while it follows the upload. The number grows with each notification: the rounds of
`flow_wait`, the seconds of the `flow_upload` call. The answers themselves don't change, and still come after at most 50 s.

An error says what failed, and that this call spent no credits. With a key that was used before, `flow_generate` also says
that the earlier click can have spent its price. If the error happened on the page, it also gives the path of a
screenshot, or says why there is none. The screenshots are in the `screenshots` folder of the home
folder. They can show your account, so only the newest 50 are kept: each new one deletes the oldest beyond that. Other
files in that folder are left alone.

**Making a project.** No tool can delete a project, so `flow_project_create` is careful not to make two with one name:

- It refuses a name that a project already has, and the error gives the id of that project.
- It asks Flow once for each call. If something fails after that, the error says that Flow made the project, with
  its id, or that it may have. In the second case Flow can still finish the request, so wait a minute and look at
  `flow_projects` before you ask for the same name again. Do the same when your client gave up on the call.
- The name is one line of at most 400 characters. Spaces around it are dropped, and a blank name is refused before
  the browser starts. Upper and lower case count as different names.

**What is in a project.** `flow_assets` lists everything at once, whatever Flow's grid shows or is filtered by:

- `type` is `image`, `video`, `voice`, `scene`, `collection`, `character` or `text_tile`, as Flow's code calls them.
  Uploads are images and videos too. Something that the server doesn't know is listed as `unknown`, with Flow's number
  for it, such as `unknown (12)`.
- `state` is `success`, `pending`, `scheduled`, `failed` or `canceled`. Like Flow's page, the tool calls an image that
  is pending for more than 10 minutes failed, and an import after 3 hours.
- Only media have a `media_id` and a `state`. They are `null` for a scene, collection, character or text tile.
- Items inside a collection are listed as well. The trash, and media that belong to a scene or a character, are not.
  Flow's grid doesn't show those either. Of an item with older or upscaled versions, only the current one is listed.
- Failed, canceled and voice items are listed, also where Flow's grid hides them. An `unknown` without a state is an item
  whose medium Flow did not send.
- Only finished images and videos were seen for real. The other types and states come from the code of Flow's page, and
  were tried with made-up data only.

**Downloading.** `flow_download` saves the file that Flow keeps, in its original size, with no Save dialog. It is the same
file as from Flow's own menu entry "Original size" ("Tamanho original"). It never makes a larger version.

- `folder` is a full path, or one that starts with `~/`. A missing folder is made. On Windows a full path has a drive, such
  as `C:\`, or is on a share, and `~\` works too.
- `name` is the whole file name, such as `shot-1.mp4`, and is used as you write it. On Windows it can't have `\ : * ? " < > |`,
  a dot or space at the end, or be a device name such as `CON` or `NUL.mp4`, and it has at most 255 characters (bytes on
  macOS). Without it, the name is the title, cut to 120 bytes, and the media id: `Woman_on_a_train_<media id>.jpg`. So
  far Flow's images were all JPEG and its videos MP4.
- A file that exists already is an error. With `overwrite: true` it is replaced, but only when the new one is complete.
- Only what `flow_assets` lists as an image or a video with the state `success` can be downloaded. Older and upscaled
  versions can't.
- The file gets its name when all of it has arrived and its size is the one that Flow gives. A download that fails leaves
  no file, at most a folder that it made. One whose process is killed leaves a `.flow-….part` file in the folder, which macOS hides.
- `duration` is `null` for an image. `prompt` and `model` are `null` for an upload. For an image that was edited by marking
  parts of it, `prompt` is what was asked for each part. A pointer such as `{{1}}` comes back as the title of its picture,
  and `{{Charon}}` as the name: write the pointers again before you use such a prompt once more. `model` is the name that
  Flow shows, such as `Veo 3.1 - Lite`, or Flow's own key when it shows none.
- `width` and `height` are as a player shows a video. An image that is only marked as turned (EXIF) is not turned here.
- Without `ffprobe`, or when it can't read the file, the file is saved all the same. The four measured values are then `null`,
  and `note` says why.

**Quoting.** `flow_quote` sets the composer, the part of the project page where a person sets up a generation, reads what
Flow then shows, and puts the earlier settings back. It takes about 6 s, and longer with
pictures: 13 s with 14 references, but up to the limit of 40 s while the computer is very busy. Voices add about 0.5 s.

- `total_credits` is Flow's price of all outputs together. Don't multiply it. It is for a prompt of text, with `start_frame` or
  `references` if you gave them, and the same for every project. `voices` didn't change it on 2026-12-13.
- `count`, like the other settings in the answer, is what Flow highlights, not what you asked for. If the two differ, the
  call is an error.
- What you leave out stays as the composer has it, or becomes what Flow picks when the rest doesn't allow it: for example,
  Flow keeps one ratio for images and videos, and picks another when a video can't have it. The answer shows what the
  price is for.
- Names are the ones that Flow shows. Letters, digits, `.` and `:` count, upper and lower case don't: `Nano Banana 3` fits
  `🍌 Nano Banana 3`, and `veo 3.1 lite` fits `Veo 3.1 - Lite`. Something that Flow doesn't offer is an error that lists
  what it offers. Some models don't offer every ratio, and some have only one length or resolution.
- `resolution` is `null` for an image model without that choice, and `length` for every image.
- A total that isn't in Flow's own price list for these settings is an error too: it can still belong to other settings.
- `settings_restored` is `false` when the server couldn't see that the composer shows the earlier settings again.
  `settings_before` then has them. If the server is killed during a quote, the composer shows the settings of the quote
  for up to 45 seconds. Then the page loads again by itself, with the earlier ones, and what a person typed there meanwhile is gone. Flow keeps one set of settings for the whole browser profile, not one for each project.
- A quote that asks only for what the composer shows already, with no `start_frame` or `references`, changes nothing,
  so the page isn't loaded again for it.

**The price of an edit.** One of `references` can be a finished video of the project, alone or with pictures, at any place in the
list. Flow then always edits that video, and uses the pictures for it. `flow_generate` starts the edit, see Editing a video.

- The answer has `edit: true`. `model` is the one that edits, whatever the composer had, `length` the length of the edit in whole
  seconds, rounded down, and `video_start` and `video_end` are the seconds that Flow takes, as its trim bar shows them. The price
  depends on the whole seconds and the resolution.
- Flow changes or drops some things without a word. Here they are errors: a video for an image, two videos, a `model` that doesn't
  edit, `length` with a video, and more pictures than an edit takes.
- A video, or a part of one, that is too short or too long is an error with its length and Flow's limit. On 2026-12-13 an edit
  had 3 to 15 s, or 3 to 10 s with Flow's smallest plan, and at most 5 pictures. These limits, like the model that edits, come
  from Flow's price list. Flow gives a length that is a little too long, such as 3.02 s for 3 s, so up to 0.1 s over the limit is
  fine when no `video_end` was given.
- `video_start` and `video_end` choose the part that Flow edits, in seconds of the video and with fractions if you want. Without a
  start it begins with the video, and without an end it goes to the end. A video that is longer than Flow can edit needs them. They
  are errors without a video in `references`, and so is an end that is not after the start or not in the video.
- Flow cuts at whole frames: it counts 30 a second for an uploaded video and 24 for one that it made. So the edit can begin and end
  up to 0.05 s from the seconds that were asked for, and more is an error. The answer has the seconds where Flow's trim bar stands.
- Flow can show the price of 3 s and ask for 4 s when a part is a little shorter than whole seconds, such as 3.99 s. The server then
  moves a start or an end that you gave by a frame, so that both are the same. It can't always when the end was
  left out, such as for a whole video of 5.99 s: that is an error, which gives a `video_end` to use.

Flow leaves out the year of the reset date, so `credits_reset` uses the year that puts it nearest to now. A free account
gets new credits every day, and Flow shows only the time: then it is the next time.

## Uploading

`flow_upload` gives the item the name of the file and 8 characters that belong to its content, such as `frame bf83e927.png`.
With that it finds an item that an earlier call has uploaded, and doesn't make a second copy, also after an answer that
was lost. Two files with the same name but another content get two items.

- **Size.** Flow takes pictures up to 20 MB and videos up to 100 MB (2026-12-12). For a bigger file the error has Flow's own
  words. A video longer than 30 s opens Flow's dialog to cut it, so the upload stops with its text and uploads nothing.
- **Time.** An upload has no time limit. One that takes longer than the 50 s of a call runs on, and the answer says how far
  it is. Call again with the same file to hear more, and for the result or the error. Flow doesn't say how much of a picture
  has arrived.
- **After 2 minutes** the answer has `ask_user`: the size of the file, how much is sent, and the question whether to go on.
  Meanwhile the upload goes on. Call again with `decision`: `continue`, and the question comes back only when nothing has moved for 2 minutes,
  or `abort`. `uploaded` is then `unknown` when all of it was sent already: the next call looks for the item
  first, for up to a minute (`state: looking`). A new session doesn't know of that, so wait a minute there.
- **The tab.** There is only one, so every other tool waits for the upload, and fails after 30 s with how far it is. More
  uploads stay in line (`state: waiting`, and `waiting_for` says who has the tab).
- When the connection breaks, Flow's page goes on with a video by itself. When it gives up, the error says so, and the next
  call starts again.
- The server sends a copy, so the file can be moved or deleted meanwhile. `file_changed` says that it has other content now.
- An upload ends with the session that started it.
- Flow keeps a JPEG copy of a picture. A video is `pending` until Flow has worked on it.
- **Rights to a video.** Before the first video, Flow shows the form "Rights to use this video". The tool accepts it with "I
  agree, do not show again" and says `rights_form: accepted`. Flow keeps that in the browser's profile, and
  `video_rights_accepted` of `flow_status` reads it there. So upload only what you have the rights to. Any other dialog
  stops the upload, and the error has its text.

## Generating

`flow_generate` clicks Flow's button once, and only when all of this holds:

- Every setting in the composer is the one that was asked for, and the price is not above `max_credits`. `0` allows only
  what is free.
- The request that the click sends has this prompt, project, number of outputs and the model that the price belongs to, and
  nothing attached but the start frame, or the references and voices, that were asked for. The page checks that itself just
  before the request leaves. Meanwhile it stops every other request that isn't known to be harmless, so Flow's agent can't
  get the prompt either.

`start_frame` is the media id of a picture in the project, for example from `flow_upload`. The video begins with it. The
page checks before the request leaves that this picture is in it, and no other.

`end_frame`, with a `start_frame`, is the picture that the video ends with: Flow makes the video between the two. It can be
the same picture. Flow's price list has a last frame only together with a first one, so `end_frame` alone is an error. It
has fewer lengths too: on 2026-12-16 Omni 1.2 Flash took both frames only from 3 to 10 s, and Veo 3.1 - Lite at 8 s. Another
length is an error that lists those Flow has, before anything is attached. The request is another one than for a first frame
(`nprQif`), and the page checks that both pictures are in it, each at its own end.

**Choosing the model.** The model decides the look and the price, so it is the user's choice. `flow_models` reads Flow's price
list for the account and lists every model with what it takes and its credits. The tools ask the agent to show that to the
user and ask, unless the user named a model. The server never picks one.

`references` are the media ids of finished pictures in this project, for an image or a video, such as a person and a
product that must stay the same. Flow gets them in the order given, unless the prompt has pointers (see below), and the
same check covers them. How many it takes depends on the model and comes from Flow's price list. More is an error that
says how many, before any picture is attached. A model that has no price with references, or none for this length and
resolution, is an error too.

For a video, the server chooses Flow's Elements mode, called Ingredients in English, and puts the earlier settings back
afterwards. Its quote is the total that Flow shows, checked against the price list for pictures to video.
`start_frame` and `references` use different video modes and cannot be used together. The same id twice, an unknown id or
an item from another project is an error. Two pictures with the same title are matched by their thumbnails.

**Editing a video.** With a finished video of the project in `references`, for `type: video`, Flow always edits that video. It can't
use one only as an example for a new video. The edit is a new item in the project, and the first video stays as it was.
It has the `ratio` that was asked for, also when the first video has another: Flow draws the scene anew for it, without bars.

- Only the first answer of `flow_generate` has `video_start` and `video_end`, not `flow_wait` or a call with a used key.
- The result has only the edited seconds. `video_start` and `video_end` choose them (see The price of an edit), and the rest
  of the first video is not in it.
- Pictures can go with the video (see The price of an edit for how many), such as "Replace the cube with the object of
  {{2}}". A second video, a `start_frame` and a `length` can't. `model` is needed, and must be the one that edits.
  `resolution` and `count` work as for a new video.
- `{{n}}` counts every item of `references`, the video too. A pointer to the video itself is an error, as Flow drops it from the
  prompt: describe the video in words, such as "the video" or what is seen in it.
- The same check covers the request: this video, its seconds, the pictures and the prompt. The name of the model says nothing about
  the length of an edit, so the whole seconds in the request must also be those that the price is for.

**Voices.** `voices` are names of Flow's own voices, for the people who speak in a video: `["Charon", "Kore"]`. Flow had 30
of them on 2026-12-13, and says in a few words how each sounds, such as "Male, informative, lower pitch" for Charon. A name
that Flow doesn't have is an error that lists all of them, so `flow_quote` with a made-up name, and any picture in
`references`, shows the list for nothing.

- They go with `references` for `type: video`: with pictures for a new video, and with a video that Flow edits. For an image
  they are an error, as Flow would drop them without a word. So they are without `references`, where Flow starts nothing, and with
  `start_frame`, which is another mode of Flow.
- Upper and lower case are the same. The answer has Flow's own spelling. The same voice twice is an error, and so is an empty list:
  leave `voices` out instead.
- Point at a voice with its name in double braces: "The man of {{1}} says 'Good morning' with the voice of {{Charon}}". A
  pointer to a voice that isn't in `voices` is an error at once. A voice without a pointer goes along all the same, but
  nothing then says who speaks with it.
- How many fit depends on the model and comes from Flow's price list. On 2026-12-13 it was 5 for a new video with Omni 1.2 Flash, 3 for
  an edit with it, and 1 with Veo 3.1 Lite. More is an error, as Flow leaves out the rest without a word.
- A voice works with Omni 1.2 Flash and with Veo 3.1 Lite (heard on 2026-12-14). It wins over the picture: a bearded man with
  the voice of Zephyr, a woman, spoke with hers. So choose a voice that fits the person.
- A pointer changes the order of the voices as it does for pictures (see Pointers). The page's check covers the voices and
  their order too.
- With a key that was used before, `voices` has to be as it was the first time, also in its order and in upper and lower
  case, like every other argument.
- Only Flow's own voices are proven, not one that a person has made in Flow.

**Pointers.** `{{1}}` in the prompt points at the first of `references`, `{{2}}` at the second: "The woman of {{1}} holds the bag
of {{2}}". Flow then gets a real mention of that picture, as when a person types `@` and picks it. It works for an image and for a
video, and the same pointer can be there more than once.

- The number has no spaces and no leading zero. A pointer to something that isn't in `references` is an error at once, and
  nothing is started.
- `{{` always begins a pointer, so a prompt can't have it for anything else, also without `references`. A number is a
  reference, and anything else the name of a voice. So `{{bottle}}` and an open `{{1` are errors. `}}` without a `{{` before
  it is text, because JSON ends that way, and so is a single brace.
- The text reaches Flow as you wrote it, but a mention can get a space before and after it.
- A mention changes the order of the pictures: Flow gets first those without a pointer, in the order of `references`, and then the
  others in the order of their last pointer. So don't use pointers and positions, such as "image 2", in one prompt. A position alone
  works for an image. For a video it is not safe: the wrong picture can be used.
- Each pointer takes up to a second or so of the call's 40. Ten pictures and two voices with seven pointers fit, but a very
  busy computer can be too slow for them. When the time runs out before the click, nothing was started and the key is free.

`key` is a name that you choose for one generation, such as `shot-3-take-1`. A key clicks at most once, ever. Its record
is written when the prompt is in the box, just before the click. Until then nothing can start a generation in that page,
also when a person clicks in the window or loads the page again: that ends the call with an error, and the key stays free.
When a call fails or times out, call again with the same key and the same arguments: it looks in the project for what the
first call has started, and answers like `flow_wait`, with `credits_now`. Use a new key for another take, or when the
state is `refused` or `failed` and `credits_spent` is 0. The records are in the `generations` folder of the home folder.
They have the prompts and the account, and nothing deletes them.

`credits_spent` is `unknown` when the balance changed by another amount than the price, for example because you generated
something by hand at the same moment, and when an output that costs credits failed. `flow_download` gives what one output
has cost, and it is `unknown` in the same cases, also for an output that was made when another one of its click failed.

`flow_wait` takes the job ids and looks in the project, about every 10 s, until all of them are settled or 50 s are over.
While `all_settled` is `false`, call it again with the jobs that are `working` or `unknown`. It knows every job of this home
folder, also after a restart.

- `failed` means that not all outputs came. `media_ids` still has the ones that did, `failed` the others with what Flow
  says about them in `detail`, and `missing` counts those that the project doesn't have.
- `unknown` means that the answer to the click was lost. When the project still has nothing of it after 15 minutes, the
  job is `lost`.
- `problem` says why the server could not look at a job in this call, for example because the active account can't open its
  project. The other jobs are there all the same.
- `account` and `credits_now` are those of the last look, and `null` when there was none.

## Several calls or sessions at once

There is one tab, so everything that uses it takes turns: the tools, the `browser:*` commands and setup, in one
agent session or in several. `flow_stop` waits too, so it never closes the browser under another call.

- A download needs the tab only to find the file. While the file is fetched, other calls run, also other downloads. When
  the client cancels a download or closes the connection, the fetching stops and nothing is saved.
- Start at most 10 downloads at once. Each needs the tab for about 4 s, in turn, and many MCP clients give up after 60.
  That time includes the wait for the tab, and a file that arrives after it is lost.
- `flow_wait` has the tab only while it looks, about 4 s each time. Quotes, generations and downloads run in between. Don't
  call `flow_stop` during a wait: the next look starts the browser again.
- Calls of one session run in the order they came, however long that takes. Between sessions there is no fixed
  order.
- A call waits at most 30 seconds for another session or command, because many MCP clients give up after 60.
  Then it fails with an error that
  says who has the tab, such as "setup is waiting for the sign-in". `browser:status` first shows whether the
  browser runs, and waits only 5 seconds to read the account.
- A call with arguments that are wrong whatever Flow shows, such as an id that can't be a project's id, or a
  `start_frame` for an image, fails at once and doesn't wait for the tab.
- When a process ends or is killed, its turn ends with it. The turn is a lock on the file `tab.lock` in the home
  folder. Don't delete that file while something runs. Another home has its own tab and its own lock. On Windows nobody
  else can open a locked file, so the text about who has the tab is in `tab.holder` next to it.
- When the client cancels a call that still waits, the call never runs. When it closes the connection, the same
  happens to every waiting call, and the server ends. A call that already has the tab finishes its work first (but `flow_generate` doesn't click any more),
  but nobody gets its answer. Some clients kill the server 2 seconds after they close, which cuts that call short. On
  Windows there are no signals between processes: a client that doesn't close the connection ends the server at once.
- A call that has had the tab for 40 seconds fails and closes the browser, so one that hangs doesn't block
  everything. The next call starts it again. `flow_generate` clicks only when at least 10 s of that time are left,
  and otherwise starts nothing. It waits for Flow's answer to the click only as long as fits in the time. Once the click
  settles, the steps after it (the balance, and the composer's settings put back) get 40 s again; on a slow late click
  that can finish after a client's 60 s timeout, and calling again with the same key then gets the result.
- After one session calls `flow_stop`, the next call of another session starts the browser again.

## Without a window

The browser runs without a window (headless). To see what the tools do, set `FLOW_MCP_HEADLESS` to `no` in the `env` of the
MCP configuration.

The tools work while the Mac's screen is locked and its display is off, with a window and without one. While the Mac itself
sleeps nothing runs, and a call that sleep interrupts fails. So keep a locked Mac awake for longer work, for example with
`caffeinate -i -s`.

On Windows, a locked screen and a display that is off have not been tested.

- The setting counts when the browser starts. One that is already open stays as it is, until `flow_stop`.
- Setup always opens a window, because a person has to sign in there. If the browser runs without one, setup closes it
  first.
- `npm run browser:status` says when the browser runs without a window.
- Google can tell: the browser then calls itself `HeadlessChrome`. On 2026-12-12 Flow gave the same account, balance,
  projects, items, downloads and quote as with a window, and made images and videos.

## Flow's language

The server knows Flow in English and in Portuguese. It opens Flow in the language of the Google account. If that is
another one, set `FLOW_MCP_UI_LANG` to `en` or `pt`: the server then adds `?hl=en` or `?hl=pt`
to Flow's address. The account's language stays as it is, but the tab shows Flow in that language to a person too, until
Flow is loaded without that ending.

The answers are the same in both, except for `credits_reset_text` and the words that an error takes from Flow.

## Good to know

- **Close the browser when you are done**, with `flow_stop` or `npm run browser:stop`. While it runs, any program on this
  machine can use its debugging port to act as your Flow account.
- **Keep the profile folder.** It holds the login. Without it you have to sign in again.
- **The browser is our own copy** in the home folder. Don't use the one in Playwright's cache: a Playwright
  update can delete it.
- **One tab.** The server and the commands use the tab that is open. `browser:status` and
  setup load Flow's home page in it, because a page that has been open for a while can show an account that has
  signed out since.
- **Only our browser.** The server and the commands use and close only the browser that runs on this profile. If
  another program or browser has the port, or this profile's browser runs on another port, they say so and leave
  it alone.
- **The browser can quit by itself** a few seconds after it starts. The cause is unknown. The next tool call
  starts it again.

## Flow's pages

The names that the code looks for, in each language, are in
[`src/labels.ts`](../src/labels.ts).

- **Generations:** the click sends `Z9cAtf` for an image, `YhhmEf` for a video, `eb1hJf` for one with a start frame, `MZZa6b`
  for pictures to video and `jIps6` for the edit of a video. Flow's page makes up an id for each click and puts it last in
  the request. Flow keeps it with every output of that click. The server puts its own id there, which is in the record before
  the click. So a job is found again also when the answer is lost.
- **Several accounts:** an address has the number of the account, such as `/u/1/project/...` for the second one. An address
  without a number is the first one's. The server keeps the number that the tab has. Flow sends a number that no account
  has to `/u/0/`.
- **Balance:** in the panel that the account button opens. Flow reads it when a page loads and
  when its window gets the focus. Until then, a page shows the old number after credits are spent elsewhere.
- **Projects:** the home page shows the first 21, and loads the next ones when its end comes into view. Flow's
  page doesn't check whether a name exists already, so the tool does. Projects that other accounts share with you
  have not been tested.
- **What is in a project:** the grid keeps only the tiles near the visible part in the page, and the tile of a video has no
  media id. The page receives everything in one answer, to its request `Zzl0ze`, so the tool reads that.
- **The original of an image or a video:** its link is in the answer to Flow's request `as29s`, which the page sends when a
  person picks "Original size" ("Tamanho original") in the download menu. The server sends that request by itself, and `HTrJv` for the names
  of the models. Both only read.
- **The quote:** Flow's page works it out by itself. To check it, the server asks for the models with their prices (`HTrJv`)
  and for the account's plan (`nzlxg`). Both only read. An edit of a video has its prices in a table of its own there, for each whole
  second and resolution.
- **"What's new" dialog:** Flow opens it once per account when it has news, and only on a project page. If the
  news has slides, the dialog's button works only after the last slide. The server closes it.
