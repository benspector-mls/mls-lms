# What you can do

This application hands out coursework, collects it, and gets feedback back to students. It replaces GitHub Classroom for The Marcy Lab School's fullstack program, and it adds one thing Classroom never did: it drafts a grading report for the instructor to edit and approve, so the same feedback is written once instead of typed into three systems.

There are three kinds of account. **Fellows** hand in work and read the feedback on it. **Instructors** run one or more programs: they write the assignments, decide who is on the roster, and grade. **Admins** are instructors who can also decide who else is staff.

This file says what each of them can do. Why the application is built the way it is, is in [ARCHITECTURE.md](ARCHITECTURE.md). How to run it is in [README.md](README.md). What is not built yet is at the [end of this file](#what-it-does-not-do), with the detail in [ROADMAP.md](ROADMAP.md).

Four words that mean something particular here, used throughout:

- A **program** is one running of everything a group of fellows does together — "Software Engineering Fellowship, Fall 2026". It owns the roster, the daily check-in, and the courses. Next year's is a different program with its own fellows and its own records.
- A **course** is one subject inside a program. It owns the assignments, the gradebook, and the teams that hand work in. A program usually runs several: a prework course, then the fellowship itself.
- A **cohort** is how a program's roster is divided between its instructors — "Instructor A grades Cohort A". It is a filter for marking and nothing else. Fellows never see one.
- A **module** is a named part of a course that assignments and readings sit under. An instructor creates them and puts them in order; nothing derives them automatically.

---

## Signing in, and your account

**Everybody signs in with GitHub.** There is no password, no signup form, and no password reset, because there is no password to reset. Students need a GitHub account for the coursework anyway.

**Signing in does not put you in a course.** It creates your account and nothing else. Fellows join a program with a link their instructor sends, which admits them to every course in it; instructors are given access by an admin.

Your **Profile**, reached from your name at the bottom of the sidebar, has one thing you can change: **the name everybody sees**. It starts as whatever GitHub had for you, or as the front half of your email address, which is why it is worth correcting — that string is what your instructor reads down the roster, the gradebook, and every piece of work they grade.

Everything else on that screen is read-only and says where it comes from: your email is the one GitHub authenticated, your GitHub username is recorded when you sign in, and your role is an admin's decision. The screen also lists what the application stores about you and, in as many words, what it does not: no date of birth, no address, no phone number, no government identifier, no payment detail.

The one other thing that screen does is hand out the address of your own **calendar feed**, so your due dates appear in a calendar you already keep — see [your due dates in your own calendar](#your-due-dates-in-your-own-calendar).

Directly beneath the calendar address sit your two notification settings: whether this application sends you a Slack message when something happens to your work, and whether it sends you a summary of what is outstanding. Both start switched off, and nothing is sent until you turn them on. See [Slack notifications](#slack-notifications).

Beyond those there are no settings. No email change, no way to delete your own account. The light and dark toggle in the header is the only other control, and it is not remembered between devices.

---

## Finding a page, an assignment or a person

**Search**, at the top right of every screen, opens a box where you type part of a name and then open what it finds. **Cmd+K** opens the same box, or **Ctrl+K** on Windows. Inside a feedback box, or anywhere else you write, Cmd+K adds a link instead, as it does in most editors.

What the box finds depends on who you are.

- **An instructor** finds pages, assignments, fellows, attendance days and lessons. A page is any screen in the sidebar and each of its tabs, written with its course in front, so `triage` lists every course's Triage, `intro triage` narrows to one course's, and `settings` lists the program's settings beside each course's. An assignment opens its grading queue, a fellow opens their record, and a lesson opens that chapter.
- **An attendance day** can be typed the way you would say it: `nov 12`, `11/12`, `tuesday`, `today` or `yesterday`. A day opens that day's attendance screen, and today opens the morning's board.
- **A fellow** finds their own pages, the assignments handed out to them, and their lessons. An assignment opens on the course page.

**It searches the program you are in.** The box covers the program the sidebar is showing. On a screen that belongs to no program, such as Rubrics or the program list, it covers every program you instruct that has not been archived, and each result names its program and term.

**It finds things by their name, not by what is written inside them.** To search the text of the lessons, use the search box in the bar above the lessons.

Each group shows eight results at most and says how many more matched. Typing more of the name narrows the list.

---

## What an admin can do

An admin can do everything [an instructor can do](#what-an-instructor-can-do), in **every** program, without being added to it. That is the main thing to understand about the role, and it is the recovery path when an instructor leaves mid-term: an admin can reach their programs, hand them to somebody else, and keep the year running.

Seven things are an admin's alone.

### Deciding who is staff

**Admin → Staff** lists everybody who is an instructor or an admin, with the programs they instruct.

**Instructor invitations**, on the Staff screen's **Invitations** tab, are how somebody becomes staff. Generate a link, copy it, and send it however you already talk to that person — the application sends no email. Opening it and signing in makes them an instructor. An invitation is **single use and expires after seven days**, because it grants access to authoring and to every fellow's grades in every program, so a forwarded one costs a great deal.

A **used invitation cannot be revoked**, and it stays on the list on purpose. It has stopped being a way in and become the record of how somebody got access, which is the question worth being able to answer months later. Taking their access away is a role change, not a tidied list. An unused invitation can be revoked at any time.

### Putting an instructor on a program

**Programs** on a person's row opens the list of every program, ticked where they instruct one. Tick, untick, and press Save; the whole list is written at once, so three corrections are one decision rather than three.

This is the third way somebody comes to instruct a program, and it is the one for the cases the other two cannot reach: an instructor who redeemed an invitation months ago and was never added to anything — which the screen marks in amber as **No program yet** — and one who has left the school and has to come off every program at once. The instructor link is still how somebody joins a program they were *sent* a link for.

**It grants no role.** A student account is refused and you are told to send an invitation instead, which is the same rule the link follows: staff access is granted through an invitation so that there is a record of it.

Three things it refuses, and each is worth knowing before you press Save rather than after:

- **A fellow of a program cannot also instruct it.** Being both would put their own submissions in the queue they are meant to be working through. Remove their enrollment from that program's roster first.
- **A program cannot be left with no instructors.** Nobody could author in it or grade it, and the only way back is editing the database — the same rule as revoking the last admin.
- **Removing whoever owns a program hands it to the longest-serving instructor left**, which is not something anybody would guess, so the screen says whose it is now.

Taking somebody off a program also takes their name off its courses. Archived programs are in the list and can be changed, unlike through the link — correcting the record of who ran a year that is over is exactly what this is for.

### Granting and revoking admin

The same screen promotes an instructor to admin and demotes them back. Two rules:

- **You can only move somebody between instructor and admin.** A student cannot be promoted directly; they have to go through an invitation, so there is always a record of how they became staff.
- **The last admin cannot be revoked.** There is no way to create the first admin from inside the application, so an application with no admins has no way back except somebody editing the database.

### Test students, and checking a course as a student meets it

**An admin cannot accept an assignment.** Accepting creates a repository named after the accepting account, and an admin's is not a student's. This is why test students exist rather than being a convenience.

On the **Roster** tab of any program's Fellows screen an admin can **add a test student** — a real, working fellow account that is on the roster and can accept, hand in, and be graded like anybody else, in every course of the program. Use one to walk your own course before fellows meet it: accept the assignments, read your own instructions from the other side, and find out whether they make sense.

### Viewing as a test student

**View as** on the roster puts you inside the application as that test student — their dashboard, their courses, their assignments. An amber banner across the top says whose eyes you are looking through and is how you come back out.

Two things to expect while you are in that view. Your admin powers are **refused**, because to the application you are a student for the length of the session. And the Profile screen is now the test student's, so saving a name there renames them rather than you; the screen says so.

### Writing the competency list

**Admin → Competencies** is what a fellow chooses a goal from: competency groups, the competencies under them, and under each one the skills to work toward and the pitfalls to work away from. One list for the school, written here and shared by every program.

**Each competency says which fellowships it is offered to.** The competencies about how somebody works and learns are usually offered to both the software engineering and the data analytics fellowships, and a technical group to one of them — so what the two share is written once rather than kept twice and left to drift apart. A fellow is shown their own programme's discipline and nothing else, and a competency group left empty by that is not shown at all.

**Editing this cannot damage a goal.** A goal copies its entry's wording the moment it is set and never reads it back, so rewording an entry, moving it, or deleting the whole competency leaves every goal already written exactly as its author wrote it. That is why deleting asks for no confirmation beyond the click: there is nothing of anybody else's to lose.

The one refusal is a **competency group that still holds competencies**, which says how many and asks you to move or delete them first.

### Writing the skills taxonomies

**Admin → Skills** holds one taxonomy per fellowship: Software Engineering and Data Analytics. Each taxonomy is a list of groups — Technical Reasoning, Implementation, Verification and Quality Control, and so on — and under each group are the skills that an assignment's sections are tagged with. The lists were seeded from the taxonomy documents in the curriculum repository, and the Skills tabs read whatever is here.

A skill can hold **sub-skills**, which name one thing a fellow does inside it: Python Programming holds "Writing a guard clause", "Writing an accumulator" and about forty more. Each skill has:

- a name
- a canonical id, such as `reading-a-traceback`
- a definition, which says what a fellow can do when they have the skill

#### Adding, renaming and moving skills

- **Add a group** sits at the top of a taxonomy.
- **Add a skill** on a group's line opens a form. Its **Parent skill** choice makes the new skill a sub-skill of one of the group's skills.
- **Rename** turns a group's name into a text box in place.
- The pencil on a skill or sub-skill opens the same form, to change its name, id or definition, or to move it to another **Group**, to another **Parent skill**, or to no parent.

A move carries the skill's past scores with it, so they stop counting toward the parent and group it leaves and start counting toward the ones it joins. The form says which before you save. A skill that holds sub-skills cannot become a sub-skill, and moving it to another group takes its sub-skills along.

**Editing this changes no grade.** The tabs read scores from approved reports when they open, so renaming a skill renames it on every tab at once.

#### Downloading and importing skills as a spreadsheet

**Download CSV** on a taxonomy's tab saves its skills as a spreadsheet file, one row per skill, with each sub-skill on the row after its skill. The file has five columns:

- **Group**, the group the skill sits in
- **Name**
- **Canonical id**
- **Parent canonical id**, which is blank for a skill and holds its skill's canonical id for a sub-skill
- **Definition**, which may be blank

**Import CSV** reads a file in the same shape into the tab it is opened on, so the quickest way to change many skills at once is to download the file, edit it in a spreadsheet, and import it back. The dialog repeats what each column holds and shows an example. What each row does depends on its canonical id:

- A row with a new canonical id adds a skill at the end of its group, or a sub-skill at the end of its parent's.
- A row with a canonical id already in the taxonomy changes that skill to match the row, including moving it to another group or parent.
- A group the taxonomy does not have yet is added.
- A skill the file leaves out stays as it is. Importing never deletes anything.

Before anything is written, the dialog shows what the import adds and changes, and names every moved skill whose past scores will count toward a different group or parent. If any row breaks a rule, such as a repeated canonical id or a sub-skill in a different group from its parent, the dialog lists each problem by row number and nothing is imported until the file is fixed.

#### Deleting a skill or a group

The trash icon asks before it deletes. A skill that holds sub-skills is deleted only after its sub-skills are.

A skill that an assignment's section names cannot be deleted until that section is tagged with something else, because deleting it would silently drop every fellow's scores on that section from the tabs. The screen says which assignments, and how many. A group is deleted only once it is empty.

### Writing the coaching form

**Admin → Coaching forms** is what a coaching session is run through: the sections of the form, the questions in each, and the parts of the fellow's record the form shows beside them. One set of forms serves the school and is used by every program, so next year's program runs the same conversation without anybody rebuilding it.

#### Keeping more than one form

**Keep more than one form if the term calls for it**, such as a first-session form and a mid-term one. Mark one as the **default**, which is the form a session starts from unless the coach picks another. **Duplicate** a form to start a variant from it rather than from nothing.

#### Sections and items

Open a form to write it. A form is a list of sections, each with a title and an optional caption, and each section holds its items in order. **Drag** a section or an item by its handle to move it. An item is one of three things:

- **A question**, with a prompt and an optional caption under it. A question is **short text**, **long text**, a **scale** between two ends you name, a **single choice** or **multiple choice** from options you list one per line, or a **yes or no**.
- **The temperature check**, which is always 1 to 10 and colored by band. A form holds at most one, because the record's session list, the Fellows screen's Coaching tab, the CSV export and Themes all read it.
- **A data panel**, which draws part of the record where you place it: the fellow's discussion topics (on a draft only), their goals with the conversation under each, their GCF history, or their attendance calendar with the term's figures above it.

**Change an item's kind** from the select on its row. The words, the caption and both switches stay, the options stay between the two choice kinds, and whatever the new kind needs starts fresh. **Duplicate** an item to get a copy right under it, ready to reword.

#### Who reads each answer

Two switches on every question decide who else reads the answer:

- **Shared with the fellow after the session is completed** puts the question and the coach's answer on the fellow's coaching history beside the snapshot. Every answer without it stays staff-only.
- **Show on the Fellows Coaching tab** makes the answer a column on that tab, under a short heading you give it, so the questions you want to scan across a whole cohort are the ones that appear there.

The school's standard form marks its five check-in prompts for the tab and shares nothing.

#### Saving, and what a change does to sessions

**Save writes the whole form at once.** Until you press it, nothing has changed for anyone, which is why a half-written question is safe to leave open. If somebody else saved the same form while you had it open, your save is refused and asks you to reload, rather than silently overwriting theirs.

**Editing a form cannot change a session.** A session copies the form it was started with, so rewording, reordering, or deleting a form leaves every session already begun exactly as it was. The screen says so beside the controls that would otherwise look dangerous. Deleting the default form only means that starting a session asks which form to use every time, until another is made the default.

### Copying the lessons from GitHub

**Admin → Lessons** lists the curricula courses can show: each a GitHub repository written for GitBook, such as the software engineering curriculum. **Add** one with a name, its repository as `owner/repo`, and a branch if it should not be the default.

The LMS copies every curriculum from GitHub every 15 minutes. After pushing an edit that should not wait, press **Sync now** on its row. The lessons update at once, and the row lists anything to fix:

- a page the table of contents links that does not exist
- an image a lesson shows that is not in the repository
- a GitBook block the LMS cannot draw, which fellows would otherwise see as plain text

A curriculum no course shows can be removed; one a course shows cannot, until its courses choose another.

### Reaching every program

An admin passes every check a program makes about who instructs it. So you can open any program's attendance, roster and settings and any of its courses' triage, gradebook and coursework, archive either, delete either, transfer who owns a program, and remove an instructor from it, without anybody adding you first.

---

## What an instructor can do

### Getting access, and getting into a program

An admin sends you an **instructor invitation**; opening it and signing in makes you an instructor. That gives you the role, not any particular program.

To instruct a program somebody else set up, they send you its **instructor link** from the program's Settings screen. Opening it and pressing the button adds you. That link admits an existing instructor to one program — it never makes anybody staff, so sending it to a fellow does not promote them, and they are told an admin has to invite them first.

An admin can also put you on one directly, from **Admin → Staff**, without a link changing hands.

**One link covers every course of the program**, because every instructor of a program can work in all of them: author, grade, and read every fellow's work. What the **Who teaches what** grid on the program's Settings screen decides is whose name a fellow sees on a course, who gets added as a collaborator on the repositories it generates, and which course your own screens open on. Getting it wrong costs a GitHub notification, not access.

The person who created the program additionally **owns** it, which means archiving it, deciding who else instructs it and who is named on which course, and deleting it. An owner can only be removed by themselves or by an admin.

### Where the application opens

Opening the application takes you back to the screen you were last on. If you spent Tuesday afternoon in one course's gradebook, Wednesday morning starts there; if you spent it setting up next year's program, it starts on that program's screen, which matters because a program is created with no courses in it at all.

It remembers the screen rather than the exact thing you had open, so a morning spent grading one assignment reopens on that course's coursework rather than on the assignment — which may have been rewritten or deleted since. A course or program that has been archived, or that you no longer teach, is not reopened; nor is anything, the first time you sign in on a new computer. In all of those cases you land on the newest course you teach, or on the program list if you teach none yet.

This is remembered by your browser, so it is per computer rather than per account, and clearing your cookies clears it.

### Sorting a table

**Press a column's heading to sort the rows by it**, and press it again to reverse it. A fellow with nothing in that column, such as no score yet or no GitHub account, sits at the bottom whichever way the column points, and fellows who tie on the column are in name order.

**Sort sorts by up to three columns at once.** The button sits beside **Full screen** above these tables:

- the gradebook's tabs
- the Performance, Coaching and Trends tabs of the Fellows screen
- The whole term on the Attendance screen
- a check's attempts page

Each row of the Sort panel is one column with its own direction, and you drag the rows into order. The first column decides the order, and each column below it orders only the fellows who tie on the columns above. Sorting by Missing and then Handed in late, for example, puts the fellows with the most missing work first, and among fellows with the same number missing, the ones who handed in the most late. **Reset sorting** returns the table to the order it opened in. Where a screen has a second table beneath, such as removed fellows, both tables follow the same sort.

**Pressing a heading keeps a sort of several columns.** Pressing a column that is already in the sort reverses that column and leaves the others in place. Pressing any other column replaces the whole sort with that one column, so when the sort holds more than one column, the screen names the columns it would replace and asks first.

The roster has no Sort button, and each of its tables is sorted by its own headings. No sort is remembered: reloading a page returns its table to the order it opened in.

### Downloading a table

**Download CSV saves a table as a spreadsheet file, exactly as the table shows it now**: the same search, cohort, sort, dates and, on the Skills tab, the same open groups and skills. The button sits beside **Full screen** or above the table on these screens:

- the Skills, Performance, Trends and Coaching tabs of the Fellows screen
- the roster of active fellows
- a check's attempts page
- the GCF screen
- an assignment's section scores
- a skill's page under Fellows → Skills, with the assignments that are open

The file has one column for each column on the screen. Where a heading spans several columns, each column's name joins every heading above it, such as "Group – Skill – Total" on the Skills tab. A cell holds the figure you see, without the smaller figure beside or beneath it, so a column can be sorted and summed. Colors and arrows do not carry into a spreadsheet. An **Average** or **Median** row above the fellows is kept, and a **Distribution** row is left out, because a picture has no figure to put in a spreadsheet. A name carries "(test student)" after it for a test student, the roster gives each fellow as `Name <email>`, and a check's Submitted column gives the full date and time rather than "3 days ago". The file name ends in the day you downloaded it.

The gradebook, The whole term on the Attendance screen and a fellow's coaching history have their own **Download CSV**, described with each screen. Each of those files is built from the records rather than from the table, so it carries facts the table does not show, such as each fellow's email address.

### Starting a program, and adding its courses

#### Creating the program

**New program** on the Programs screen asks for three things: a name, a **term** — when it starts, in whatever words you use — and which **fellowship** it is a run of. The form asks for both the name and the term because a school runs several programs a year and each program runs every year, so either alone would not say which one you meant. A program is created **empty**.

**The fellowship decides which competencies its fellows set goals against**, and nothing else. Unlike the name and the term it can be changed later, from the program's Settings screen; goals already set keep the wording they were built on, so nobody's record changes underneath them.

The first thing a new program needs is its roster: who you are expecting, and the join link to send them. The courses come next.

#### Adding a course

**New course** on the program's Settings screen asks for a name and a **short name** — a few characters that go at the front of every repository the course generates, so `fse-f26-swe-1-4-loops-jsmith` sits beside next spring's `fse-s27-…`. One is suggested from the course name and the program; edit it if you would rather read something else across forty repository names.

**The short name is settled when the course is created and cannot be changed afterwards**, because the repositories are already named after it and renaming here would not rename theirs. That is why creating a course has a review step. The course's Settings screen shows the short name, an example repository name built from it, and how many repositories already carry it.

**The course's name, on the other hand, can be changed whenever you like** — the two controls sit next to each other on that screen for exactly that reason. The name is what fellows see in their sidebar, what every heading says, and what a subscribed calendar puts beside each deadline, and nothing in the application matches on it. The short name below it is in the name of forty repositories on GitHub, and changing it here would rename none of them.

#### Copying last year's course

**You can copy last year's course.** Choose any course you instruct — in any program, which is the ordinary case — and its modules and assignments are copied across, **unpublished and with the dates cleared**, so you set the new year's due dates rather than inheriting last year's.

#### Publishing a course

**A new course arrives unpublished, and that is deliberate.** Everybody on the program's roster is already a student of every course in it, so publishing is what decides which courses they can find yet. A course beginning in March stays out of sight until you publish it, and **Hide from fellows** takes it back out. Hiding is not the same as archiving: archiving is for a course that has *finished*, and a course somebody spent nine months on must not read as one that never began.

### Modules, and the order the course is taught in

**Coursework** is where you create, rename, reorder, and remove them. Each one opens to show what is inside it, so you can see whether a module is in the right place and whether it has anything in it.

A module cannot be removed while an assignment is still in it. Move or remove the assignments first.

**Within a module, assignments are ordered by due date**, earliest first, and cannot be dragged into another order. Work with no due date sorts last. Modules are the only thing in a course you order by hand.

### Writing an assignment

**Add assignment**, from inside the module, project, or assessment it belongs to on the **Coursework** screen. The form opens with that unit already chosen — its heading says which, and **Belongs to** is set to it — so pressing the button inside a unit is the whole of answering "where does this go". The field stays changeable, so reaching for the wrong unit is fixed on the form rather than by going back.

Every assignment belongs to a unit and has a title, a point value, a due date, and a **completion threshold** — the share of the points that counts as complete, 75 percent by default, matching the program's Complete/Incomplete policy. The threshold is set under **How it is graded**, and changing it on an assignment that already has grades re-marks every graded submission against the new threshold.

#### The four kinds of assignment

**There are four kinds, and the kind cannot be changed once the assignment exists**, because changing it would change what its existing submissions are. How a self-directed assignment is handed in *can* be changed afterwards, which is what lets you open an existing assignment up to a second format.

| Kind             | How it reaches the student                                                                                | How they hand it back                                              | How it is graded                        |
| ---------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | --------------------------------------- |
| **Repository**   | You name a template repository; pressing Accept generates a copy for that student                         | A pull request                                                     | A drafted report you review, or by hand |
| **Google Drive** | You paste a link to a Doc, Sheet, or Slides file; pressing Accept opens Google's own "make a copy" prompt | A link to their copy                                               | By hand, or a drafted report you review |
| **Link or file** | Nothing is handed out; the assignment is the instructions                                                 | A link to work made anywhere — Canva, Loom, Figma, a deployed site — or a file into private storage, or either, as you choose | By hand, or a drafted report you review |
| **Task**         | Nothing is handed out; the task is something to do, such as setting up a laptop or joining Slack          | Nothing is handed in; the task is marked done                      | Done or not done, worth one point       |

#### Team work

**Handed in by** is the other choice that cannot be taken back. Leave it on **Each student, on their own** for ordinary work, or pick a **team set** and the assignment becomes one piece of work per team, with one grade shared by everybody on it. Any kind can be team work — a repository, a document, a file, a link. The readout under the picker says how many teams the set holds and how many fellows are on none of them, because a fellow on no team has nothing to accept.

**Handed in by** is editable up to the moment you publish and fixed afterwards. Turning team work on later would mean deciding whose work survives among students who had already handed in separately. Turning it off would leave everybody but one member holding a grade whose feedback belonged to somebody else's submission. Neither is a decision this form should make quietly, so it makes neither.

#### Repository assignments

For a **code** assignment you name two repositories, pasted as ordinary browser addresses, and then choose the instructions file and the files graded:

- The **template**, which every student's repository is generated from. It has to have GitHub's template flag set — the form checks, because otherwise the failure lands on the first student who presses Accept. Private is fine if it is in an organization this deployment covers.
- The **answer keys**, which are reference solutions the grading model reads. **This repository must be private**, and a public one is refused rather than warned about. You name a *folder* inside it and every file under that folder is used; the form lists exactly which files it resolved to, and names anything it skipped. Pasting the address of the folder you already have open in GitHub fills both fields at once.
- The **Instructions file**, which is the file in the template that tells fellows what to do, normally `README.md`. The model reads it from the template, never from the fellow's copy, so every fellow is graded against the same instructions. Saving records which commit of the template the file is read at, and the form shows that commit. When the template has changed since, the form shows the template's latest commit beside an **Update to the template's latest commit** button; until you press it, grading keeps reading the recorded commit.
- The **Files graded**, which is a checklist of the template's files and folders. A checked file is graded when the fellow changes it, and an unchecked file is never sent to the model, so a fellow's stray edit to a file outside the assignment cannot move their score. Checking a folder checks the files in it now; a file added to the template later is checked by hand. An assignment graded by the model must check at least one file, or the report cannot be generated.
- **Files created by the student**, beneath Files graded, decides whether files the fellow adds are graded. Check it for a project where fellows create their own files, and leave it unchecked where they only fill in files the template gives them.

#### Google Drive assignments

For a **Google Drive** assignment you paste the link of the template every fellow copies. A Doc or Slides template has to be shared with **Anyone with the link**, because the Tutor reads the template's text to answer fellows' questions about the assignment. When you paste a new template link, the form reads the template the way the Tutor will and refuses a template shared only within the school, so you find out while writing the assignment instead of from a fellow whose questions went unanswered. A Sheet template is not checked, because the Tutor does not read Sheets.

#### Link or file assignments

For a **link or file** assignment you tick **how fellows may hand it in** — a link, a file, or both. Ticking both is how you run a choose-your-own-path assignment: the same reflection comes back as a Word document from one fellow, a Google Slides link from another, and a two-minute Loom recording from a third, all graded against the same sections. The fellow sees both forms on their own screen and can use either or both, because one submission holds up to ten links and files together and you see all of them.

If a file is one of the ways in, you also tick which file types you will accept — PDF, images, Word and plain text, spreadsheets, Jupyter notebooks, Python. The size limit is 25MB and is the same everywhere. Ticking Python accepts a `.py` file and nothing else, which is the right shape for an exercise handed in as one script; Python work spread across several files belongs in a code assignment, where the repository holds all of it.

#### Task assignments

For a **task** you decide **who marks it done**. **Fellows can mark this done themselves** is ticked to start with, and a fellow then marks the task done on their own screen. Untick it when only you can confirm that the task is done, such as a form whose responses only you can see.

You can set either verdict on any task from its queue, which lists the whole roster because a task has no submission to wait for. Marking a task not done sends it back to the fellow, who can see that it came back.

#### Instructions for fellows

Every kind takes **assignment instructions**, written in Markdown, which the student reads in the assignment panel. They are optional: each kind's own screen already states the mechanical steps of handing in, so the instructions are for anything specific to the assignment. For a link assignment the instructions are where you say where to start: a sentence linking to the Canva template your students copy reads better than a bare URL with no explanation of what to do with it.

#### Sections

**Every section is one scored unit.** An assignment that collects work is divided into one or more sections, and the sections are the things that get a score: each question of a short response, each exercise of a coding assignment, each checklist item of a project, each criterion of a hand-graded rubric.

The sections list shows one line per section, with its label, its points, and **Skill Assessed**. Labels and headings are whatever you type; there is no section type to choose. The report groups sections by their heading.

#### Grading by the model or by hand

**One rubric scores every section.** All of an assignment's sections are graded the same way: by the model or by hand. A new repository assignment starts with a section the model grades, and a document, file or link assignment starts with one graded by hand. An assignment graded by the model names one **Rubric**, chosen from a list, and the model scores every section against it. An assignment graded by hand names no rubric. Rubrics are written on the [Rubrics screen](#rubrics-and-the-rules-a-report-follows).

**Grade this by hand instead** and **Have the model grade this instead** switch every section at once and keep each section's name, heading, points and skills. Switching to hand grading removes the tests chosen for each section, because a hand-graded section has none.

#### Tagging a section with skills

**Skill Assessed** holds the skills from your program's taxonomy that the section is evidence of. A section with nothing ticked counts toward no skill. The picker:

- lists every skill under its group, with a skill's sub-skills beneath it
- has a box to tick beside each skill and sub-skill, so an exercise that asks for a guard clause and an accumulator is tagged with both
- has a search box that narrows the list

To tag several sections at once by hand, tick the sections and choose their skills in the bar that appears. The choice replaces whatever those sections were tagged with.

#### Headings, and the order of sections

A heading is written once, as a row above the sections under it.

- **Add a heading above** on a section starts a new group from that section, and the heading's name is typed in its row.
- Removing a heading row leaves its sections under the heading above.
- The arrows on a section or a heading row move it up or down. A section moved past a heading row joins that group.

#### Tests that count toward a section

Only a repository assignment has tests, so a document, file or link assignment is never offered them. A section's **Tests** are the tests from the template's suite that count toward that section alone. With none ticked, the whole suite counts toward the section.

The tests are ticked from a list of every test the template declares, under its file and its describe block. The list has a search box, and a box on each describe block ticks every test in it. A test that other sections have chosen says how many beside its name, such as "used by 2 other sections", and stays tickable, because a test may count toward more than one section.

#### Suggest structure

**Suggest structure**, beneath the Rubric picker in **How it is graded**, asks the model to read the assignment once and suggest everything below it that can be read from the assignment: the instructions file, the files graded, the sections, the skills each section is evidence of, and the tests that count toward each section. What the model reads depends on the kind of assignment:

- For a **repository** assignment, it reads the template's instructions file and other Markdown files, its test files, its starter code under `src/`, and the list of every file. The answer key is not read.
- For a **document, file or link** assignment, it reads the rubric you chose and suggests the sections and their skills.

Where the instructions break a part of the assignment into rows that each carry points, such as a rubric table under each ticket of a project, each row becomes its own section under a heading named for that part, and a row that names its skills gives its section those skills. Rows that take points away, such as craft deductions, are left out.

The proposal appears under the button. It shows:

- the instructions file, with the one chosen now beside it where they differ
- each section with its points, skills and number of tests
- the files that would be graded, with the ones that are new marked "added"
- any files that would stop being graded
- notes, such as a file that was too large to read

**Nothing changes until you press Use this structure.** When you press it:

- A suggestion with the same name as a section already in the list keeps that section's earlier reviews, and keeps its skills where it has any. The model's skills fill sections that have none.
- Suggested files are always files the template holds, never the given tests. A suggestion that names no files leaves Files graded as it is.
- "Files created by the student" is never turned on by a suggestion.

Edit the result as you like.

<details>
<summary>How Suggest structure chooses each section's tests</summary>

Where the assignment has a test runner, each suggested section arrives with the tests named after its function already ticked. A test whose name does not say which section it checks, such as "returns true for 4", is then placed by the model, which reads the test files and the instructions to work out the section. A test matched by name is never moved. The notes say which sections had tests chosen by reading, so you can check them, and name any test that was matched with no section.

</details>

#### Suggest skills

**Suggest skills**, above the sections list, asks the model for skills alone and shows its suggestion with a reason beside each picker. Use it to tag sections you wrote by hand, or to tag again after the taxonomy gains skills, since Suggest structure never replaces a tag a section already has. Where a skill holds sub-skills, the model suggests the sub-skills the section scores. Nothing is tagged until you press **Use** on a suggestion or **Use every skill suggestion**. The button appears only once the assignment names something for the model to read: a template repository, or a **Rubric** on an assignment graded by the model. An assignment graded by hand names no rubric, so its sections are tagged by hand.

<details>
<summary>What Suggest skills reads</summary>

A section's name says which part of the assignment it is and nothing about what it asks for, so the model also reads the assignment. For a repository assignment it reads the instructions file and the template's other Markdown files, its test files, and the starter code under `src/`. For a document, file or link assignment it reads the chosen rubric. The answer key is not read. A message says so when a file was too large to read or the template could not be reached, and the suggestions are then made from what was read.

</details>

#### Suggest tests

**Suggest tests**, beside Suggest skills above the sections list, chooses tests for the sections that have none and leaves every other section as it is. Use it after writing sections by hand, or after adding a section to an assignment whose other sections already have their tests. The button appears on a repository assignment with a test runner, once at least one section graded by the model has no tests ticked.

Each suggestion appears under that section's **Tests** picker. Nothing is ticked until you press **Use** on a suggestion or **Use every test suggestion**. A suggestion disappears if you tick tests for that section yourself, or if you change the template or its branch, because its tests were read from the old suite.

<details>
<summary>How Suggest tests chooses</summary>

A section whose name names a function, such as `Question 2: is_even`, is given the tests named after that function. For the sections that names leave without tests, the model reads the instructions and the test files and chooses the tests that check each one. Either way, a test another section already uses can be suggested again, because a test may count toward more than one section. The notes say which sections had tests chosen by reading, so you can check them, and which sections were left without any.

</details>

#### Removing or renaming a section

**Removing a section that has been graded retires it.** A review that scored the section still shows that score, so the section cannot disappear from the assignment's record. The remove button on such a section reads **Retire** and says how many submissions were graded on it.

A retired section is no longer graded and does not count toward the assignment's points. It moves to the **Retired sections** line under the list, which opens to show each one with a **Restore** button. A section no review has scored is deleted outright.

Renaming a section or a heading rewrites the name on every earlier review, so old and new reports read the same.

#### Re-tagging a section that has been graded

**Re-tagging a section that has already been graded** asks one question when you save: whether the rounds graded under it should follow the new skills. Each round keeps a copy of the skills its sections were graded as evidence of, which is what the Skills tabs read.

- **Apply to graded rounds** rewrites that copy, which is right when the old tag was a mistake.
- **Keep them as graded** leaves past rounds where they were, and only new rounds take the new tag, which is right when the taxonomy's reading changed.

#### Short responses

**A short response is its questions and one Writing Quality section.** Each question is a section holding its own technical score, and a section labeled Writing Quality holds the rubric's one writing score for the whole submission. Suggest structure lists both kinds from the short response file.

The model writes one report, and the application records a score per question and the writing score, so a fellow's understanding of each question and their writing can be read apart, on the Skills tab and in the gradebook. Re-tagging a section later changes every fellow's figures for it, including work graded before the tag existed.

#### Publishing, copying and sharing an assignment

**An assignment is a draft until you publish it.** Students cannot see an unpublished one at all — a module that is full to you reads as empty to them. Publish and unpublish are on the Assignments list.

**Copy to…** on an assignment's menu carries it into another course you instruct — usually last year's into this year's — matching the module by name where it can and telling you which happened. An archived course takes no copies.

**Copy link to assignment** on the same menu puts the address fellows open that assignment at on your clipboard, ready to paste into Slack or an email. A fellow who follows it lands on their course page with the assignment open. You can copy the link of a draft to write an announcement ahead of time, but fellows cannot open it until you publish it.

### Rubrics, and the rules a report follows

**Rubrics** is in the sidebar whichever program you are in, and it lists two things on one screen: every rubric, and every rule set.

**A rubric is what the model scores a section against.** It has a **Name**, which is what the assignment form shows when you choose an assignment's rubric, and three boxes written in Markdown. **Rubric** holds the criteria and the score bands as the model reads them; a table of bands with a description of each works best. **Guidance** says how each section is scored and what its feedback holds. **Sample report** is optional: a finished report, which the model matches for tone and level of detail. The application writes every report's title, headings and scores in one layout, so a rubric does not describe those.

**Saving a changed rubric saves a new version**, and the confirmation names the version number. A rubric can be changed by the person who wrote it or by an admin. The rubrics that belong to the program can be changed only by an admin, and the form says so; to grade against something different, create a rubric of your own.

**A rule set is the tone, layout and labels that every report follows.** Each program follows the rule set an admin chose for it. A rubric's **Rules** field is left on **Use the program's rules** unless that one rubric needs a different voice, in which case you name a rule set there.

### Readings, notes, and videos

**Resources** are the things in a module that are not work: a link, a note written in Markdown that opens in place, or a YouTube or Vimeo video that plays without leaving the page. They are never graded and have no publish step — students see one as soon as you add it.

#### Writing a check for understanding

**A check for understanding** is one question you attach to a resource — about that reading, that note, or that video. Tick **Add a check for understanding** at the bottom of the resource's form and write four things:

1. the learning objective it checks
2. the question
3. what a level-2 answer looks like
4. what a level-3 answer looks like

All but the objective are Markdown, so a question can show code. Fellows see only the question: the objective and both examples stay with you and the review, so the objective may say plainly what a good answer shows. There is nothing to write for level 1: an answer that shows neither the facts nor the connections is level 1, and the review can tell that without an example.

You also choose how long a fellow waits between attempts, in days and hours. The wait starts at 0 days and 0 hours, which lets a fellow try again as soon as the review of their last attempt arrives; the limit of three attempts still applies.

#### How each answer is reviewed

Each fellow may answer up to three times. Every answer is reviewed by Claude the moment it is handed in and placed in one of three categories — **Blocked**, **Understands facts**, or **Making connections** — with two sentences to the fellow saying what the answer showed and what to think about next. Those two sentences never give the answer away, because the fellow may try again.

Nothing about a check is graded, due, or in the gradebook: a check is a reading of how a concept landed, for the fellows and for you.

#### The attempts page

The row on the Coursework screen says how many fellows have answered, as "12 of 25 answered", and opens the **attempts page**. From top to bottom it holds:

- two overviews: **current understanding**, from each fellow's latest attempt, and **first understanding**, from their first
- who asked to go over the question with an instructor, and who has not answered yet
- a table of every fellow with their first attempt, their current level, how many attempts they have made, and when. Every column sorts, and opening a row shows every response the fellow gave.

On any attempt you can set a different level — the fellow then sees yours rather than the review's — or run the review again, which is what to do when an attempt says the review did not run.

The page also carries the cohort picker the other course screens share, which narrows the counts and the table.

#### Summarizing the answers

Once fellows have answered, **Summarize the answers** on the attempts page asks Claude to read all of the answers and write what they have in common:

- the themes among the level 3 answers, the level 2 answers, and the level 1 answers
- the common failure modes, each with the fellows whose answers show it and what to return to in class

The summary is of the fellows shown. Each cohort has its own summary, written beside the whole room's rather than over it, so co-teachers can each summarize their own. The summary stays on the page until you write it again, and says how many answers have arrived since it was written. It is written for you; fellows never see it, and no fellow's name is sent to the model.

#### Removing a check

Unticking the box removes the check and every attempt at it, and the form says how many fellows' attempts that is before you save. Removing the resource removes its check the same way.

### Fellows, and the roster

**Fellows** is one screen with five tabs, each at its own address:

- **Roster** is who is on the program, in alphabetical order, and is where a program's name leads from everywhere else.
- **Performance** is how the fellows are doing now, described under [Performance: who needs support](#performance-who-needs-support).
- **Coaching** shows each fellow's latest coaching session, described below.
- **Trends** shows where every fellow will finish the program, described below.
- **Skills** is how each fellow is developing in each graded skill area, described under [Skills](#skills).

The cohort picker in the header narrows every tab, and the tab links carry it.

#### The Coaching tab

The Coaching tab reads one coaching form at a time. A picker above the table offers every form a completed session in the program was run through, and each row is that fellow's latest session through the chosen form, so answers to one form's questions never sit under another's headings. The choice is in the address, as the cohort is, so a link carries it.

#### The Trends tab

Trends shows where every fellow will finish the program, one cell per figure.

**Each cell counts how many more failures that figure's bar still allows over the whole program**, such as **can miss 22** for attendance or **can be late 9** for arrivals. A fellow already past the bar shows how far past it they are instead, such as **4 too many**, **hand in 2 late** or **resubmit 3**. A count marked with **~** rests on an estimated total for the year, and loses the mark once you type a total.

**The cell's color comes from the pace of the last four weeks**, because the count ignores how the fellow has done lately. The color shows one of three states: on pace for that bar, able to reach it with a better pace, or out of reach. So an amber **can miss 22** is a fellow whose recent pace, kept up, would use more than 22.

Hover a cell for the count in a sentence and what the recent pace would do with it, and click a name to open the Trends tab of that fellow's record.

The columns sit under these headings:

- **Reliable Presence**: Attendance and On-time Arrivals
- **Reliable Delivery**: Deadlines Hit, Assignments Submitted and Graded Assignments Completed
- **Content Mastery**: projects and assessments
- **Timed Problem Solving**: the GCF column, in a program that asks for the GCF

The table opens with the fewest figures on track first. A figure's column sorts out of reach first, then can reach the bar, then on pace, and within each by the count, fewest left first.

#### Enrolling fellows

**One roster serves the whole program**, entered once rather than once per course. A fellow who joins is a student of every course in it.

**Enrolling fellows is on the program's Settings screen**, under **Enrollment**, because it is done once in September and rarely after. Its two panels work together.

**Expected fellows** is the list of who you are expecting, written before any of them has an account. Paste one per line — GitHub username, email, or both — and the screen shows what it understood before anything is saved.

**The join link** is one reusable link for the whole program. Copy it and send it however you already talk to your fellows; the application sends nothing. **Both things are needed to get in:** the link is unguessable, so nobody finds the program by accident, and the expected list is what stops somebody who was *forwarded* the link from joining. Staff are exempt from the list.

If a link goes astray, **regenerate** it. Everybody already in stays in, and the old link stops working.

#### Removing a fellow

**Removing a fellow** takes them out of your lists and stops them handing anything else in, in every course of the program. **It does not take their work back** — they keep reading the feedback they were given, and their graded work moves to a "Removed fellows" table at the bottom of each gradebook rather than vanishing from it. **Restore** puts them back.

#### Cohorts and sorting on the roster

A column on the roster names each fellow's **cohort**, or says "No cohort" where nobody has placed them, because that is the question you ask while reading the roster. Placing them is the **Cohorts** section of the program's Settings screen.

**Sort the roster** by clicking Fellow, GitHub or Cohort. Clicking the same heading again reverses it, and a fellow with nothing in that column — no GitHub account yet, nobody having placed them in a cohort — sits at the bottom either way rather than at the top of the blanks. The Enrollment column does not sort, because the removed fellows are already a table of their own below.

### Skills

**Fellows → Skills** is a grid with a row per fellow and a column per group of your program's skills taxonomy — Technical Reasoning, Implementation, Verification and Quality Control, and the rest. Each cell reads the fellow's work on every section tagged with a skill in the group, so far this term, as a figure and a bar colored by where the fellow sits among the class. **Percent**, the view the grid opens in, shows how well the fellow did on the work that was graded. **Points** shows how much of the skill they have shown, so work they skipped counts as nothing earned.

#### Reading the grid

- **Opening a group.** The chevron on a group's heading opens the group: its name moves to a row of its own across the top, and beneath it sit a Total column and a column per skill. A second press closes it. A skill that holds sub-skills opens the same way, into a third row holding its Total and a column per sub-skill, so the group and the skill a column belongs to are always above it.
- **Definitions.** Holding the pointer over a skill's or sub-skill's heading shows its definition.
- **The Median row.** A **Median** row above the fellows gives each column's median, read from the fellows compared in that column, so gray cells and dashes are left out. The median is the mark on every bar. The number of fellows on the roster is in the **Fellow** heading.
- **The Distribution row.** Beneath the Median row, each column draws every compared fellow as a dot, placed in steps of 5% of the column's scale and colored the way that fellow's bar is. The black line and the gray stretch sit at the same places as on the bars below, so a stack of dots lines up with the fellows whose bars end there. The row shows what a single median cannot: whether a low median is the whole class, or a few fellows far below everyone else. Holding the pointer over a Distribution cell counts the fellows in each color. A downloaded CSV leaves this row out, because a picture has no figure to put in a spreadsheet.
- **Both rows stay at the top** whatever the sort, and the cohort picker narrows them with the roster.
- **Hover text.** Hold the pointer over a cell for what it leaves off: the graded points and how many sections are behind them, any missing work, work waiting for grading and work under an extension, the class median and its typical range, how far from the median the fellow sits, the other view's figure, and the proofreading count beside Technical Writing.
- **Percent and Points.** The **Percent | Points** switch beside **Full screen** chooses the view. The choice is kept in the page's address, so a link can open either view.
- **Full screen.** **Full screen**, above the grid, gives the grid the whole window, which helps once a group or skill is open.
- **Sorting.** Press a group's heading, or the arrows beside a skill's or sub-skill's name, to sort the roster by that column's figure in the view shown, lowest first, then highest, then back to name order. A fellow with a dash in that column sorts last.
- **Opening one skill.** A skill's or sub-skill's name is a link to its own page, described under [One skill across the class](#one-skill-across-the-class).

#### Percent and Points

- **Percent** is points earned over points possible on the graded sections, such as **89%** with **31/35** beside it. It reads the quality of the work that was handed in, and says nothing about work that was not, so a fellow who skipped half the work and did the rest well reads high. Their missing work is in the hover text, and the cell turns gray once enough of it is missing.
- **Points** is the points earned, such as **31 pts**, where missing work earns nothing. It reads quality and completeness together, so the fellow who skipped half the work reads low. The bar runs to the most points due to any fellow in the column.

Both views count the same sections toward the same skills, and the hover text gives the other view's figure, so either can be checked against the other.

#### Missing work, work waiting for grading, and extensions

A section tagged with a skill is **missing** for a fellow when its assignment is past their own deadline with nothing handed in. That is the gradebook's rule for a missing assignment, so an extension moves the deadline, and the gradebook, the Performance tab and this grid always agree. A section is **waiting** when the class deadline has passed, the fellow handed the work in, and no review has been released yet. A section is **extended** when the class deadline has passed but the fellow's extension has not, and nothing is handed in yet. Waiting and extended work are kept apart from missing work, because neither means the fellow has fallen behind.

Missing, waiting and extended sections count toward a skill by the same rule as graded ones, using the skills the assignment's sections are tagged with now. They never change a fellow's percentage, and in the points view missing work earns nothing.

#### Colors: where a fellow sits in the class

No program sets a bar for a skill, so each cell is judged against the class instead. The black mark on every bar in a column is the class's median, and the gray stretch behind it is the typical range, one **spread** either side of the median. The bar is filled in a color that says how far from the median the fellow's figure sits:

- **Red**: 2 or more spreads below the median, an outlier.
- **Yellow**: 1 to 2 spreads below, behind the class.
- **Light green**: within 1 spread, as expected.
- **Dark green**: 1 or more spreads above, ahead of the class.
- **Gray**: not compared with the class. In the percent view, the fellow has fewer than 3 sections graded in the column, or a quarter or more of the points due there are missing. In the points view, fewer than 3 sections are due in the column, or a quarter or more of the points due are waiting for grading or under an extension. In either view, fewer than 5 fellows in the column can be compared.
- **A dash (—)**: nothing graded yet in the percent view, and nothing due yet in the points view. In the Median row, a dash means nobody in the column can be compared yet.

The spread works like a standard deviation, so about two thirds of an ordinary class sits within one spread of the median, and about one fellow in forty sits 2 or more below by chance alone. A single red cell is a reason to look closer. A fellow who is red or yellow in two or more columns is the stronger signal, because chance rarely does that.

Five rules keep the colors honest:

- **The median, rather than the average.** One very low score pulls an average down and widens the range, which colors the fellows just above it as expected. The median and its spread barely move when one fellow is far away. The spread is the median distance from the median, scaled to match a standard deviation.
- **A spread of at least 5 points.** When nearly the whole class scores between 96% and 99%, the measured spread is a point or two, and a fellow at 88% would turn red for passing work. With the floor, a fellow has to be at least 10 points under the median to turn red. In the points view the floor is 5% of the most points due in the column.
- **At least 3 sections.** One 3-point question scored 2 reads as 67%, so a figure resting on one or two sections swings with a single answer. The percent view counts graded sections and the points view counts sections due.
- **Three quarters of the work readable.** In the percent view, a percentage built on less than three quarters of the points due describes too little of the work to compare. In the points view, points waiting for grading or under an extension would read as points not earned, so a fellow is not compared until three quarters of their due points have a released score or are missing.
- **At least 5 fellows.** A median of four figures moves with any one of them, so a column with fewer than 5 fellows compared colors nobody.

A gray cell is left out of the median and the spread. The cohort picker narrows the roster, and the class a fellow is compared with narrows with it: choosing a cohort compares each fellow with their own cohort. Colors are a reading of the class, not a grade, and the Performance tab still answers who needs support this week. A fellow's own Skills tab draws the same bars in the Percent view, against the program's whole roster; see [One fellow's Skills tab](#one-fellow39s-skills-tab).

#### Which work counts toward which skill

A section of any assignment can be tagged with one skill or several at authoring, whichever way it is graded.

- A tagged section's whole score counts toward every skill and sub-skill it is tagged with, and toward nothing when it is tagged with none.
- A section tagged with a sub-skill also counts toward the skill that sub-skill belongs to.
- A skill's figure and a group's figure each count a section once, however many of its tags lead there: a 2/3 section tagged with two sub-skills of Python Programming adds 2/3 to each sub-skill, 2/3 to Python Programming and 2/3 to Implementation.
- Only approved reports count, and only the latest round of a resubmitted assignment.
- Where you changed a score in the review screen, your score is what is read.

Tagging a section later, or changing its tag, moves every fellow's figures for it.

#### Proofreading flagged

**Proofreading flagged** counts the fellow's assignments with a section tagged Technical Writing whose report raised a spelling, grammar or rendering flag. It is a count rather than a score, because the rubric scores attention to detail as half of one writing band. On Fellows → Skills it is in the hover text of the Technical Writing cells and their group's, and on a fellow's own Skills tab it sits beneath those figures.

#### One skill across the class

**A skill's name on the grid opens that skill's page**, with the Skills tab still selected and the cohort picker keeping its choice. The page names the group the skill sits in, and for a sub-skill the skill it belongs to, which links to that skill's page. Beneath the definition, a box names the section with the lowest average and the one with the highest, and counts the work that is missing, waiting for a grade and under an extension.

The table has a row per fellow and these columns:

- **Total**: the fellow's figure for the skill, drawn exactly as the grid's Percent view draws it, with the same bar, color and hover text.
- **One column per assignment** with a section tagged with the skill, oldest due date first. Its heading gives the due date, the title, and the number of sections and points, one line each. A title longer than the column scrolls sideways inside the heading, with the whole of it on hover, and the table scrolls sideways under the fellows' names. The column holds the points the assignment's sections gave the skill.
- **One column per section**, once an assignment is opened with the double chevron beside its title. The assignment's heading then spans its sections, and each section's heading gives its label, its points and the sub-skill it is tagged with. **Open all** and **Close all** open or close every assignment at once.

A section counts when the assignment tags it with the skill now, or when the round that graded it did, so the scores behind a re-tagged section stay visible. A skill's page counts the sections tagged with its sub-skills too. An assignment that nobody on the roster has been graded on, handed in or missed is left out.

Each cell holds the fellow's score, which opens their report on that assignment; **Grade pending**, which opens the work they handed in; **Missing**; **Extended**; or a dash when there is nothing to show yet. **Average** and **Distribution** rows sit above the fellows, as on the section scores page, and follow whichever columns are open. Every heading sorts the roster, a fellow's name opens their own page for the skill, and **Download CSV** saves the table as it stands.

#### One fellow's Skills tab

**A fellow's own Skills tab**, on their record, reads the taxonomy whole for one person. It shows a card per group with the group's figure. A press opens the card to a row per skill, with its figure or a dash where nothing counts toward it yet and an **i** beside its name that shows its definition, and under each skill that holds sub-skills a list of those sub-skills with their own figures, so a fellow with 11 of 15 in Object-Oriented Programming can see which part of it the missing points came from. While you scroll through an open group, its heading and the heading of the skill you are reading stay at the top of the screen.

**Every group, skill and sub-skill has a bar showing where the fellow sits in the class**, drawn and colored as a cell of Fellows → Skills is in the Percent view, with the same key above the cards. A record has no cohort picker, so the class is every active fellow on the program's roster, test students left out: the class the grid shows with every fellow chosen. A fellow narrowed into a cohort on the grid can therefore be colored differently there. The bar's hover text gives the class median, its typical range, and how many spreads from the median the fellow sits, or why the figure is gray. A group, skill or sub-skill with missing work says so beneath its figure, as in **2 missing · 6 points**: the assignments past the fellow's own deadline with nothing handed in, and the points they carry. A group counts each assignment once, however many of its skills the assignment is tagged with. A percentage counts only graded work, so without that line a fellow who skipped half of a skill's work and scored well on the rest reads as strong.

#### A skill on the record

**Each skill and sub-skill name on the tab opens that skill's page**, with the Skills tab still selected. The page names the group the skill sits in, and for a sub-skill the skill it belongs to, which links back to that skill's page. Beneath the skill's definition are four figures:

- **Points**: the points earned over the points possible on every approved section tagged with the skill.
- **Percentage**: the same figure as a percentage, which is what lets two skills with different maximums be compared.
- **Graded sections**: how many sections the figure rests on, and in how many assignments. Technical Writing adds the proofreading count here.
- **Missing assignments**: how many assignments tagged with the skill are past the fellow's own deadline with nothing handed in, and the points they carry. Missing work never enters the points, so without this figure a fellow who skipped half the work and scored well on the rest would read as strong.

Beneath the four figures, **Class standing** draws the Percentage on the same bar as the tab, against the same class, and writes out the class median, its typical range and how many spreads from the median the fellow sits, or why the figure is not compared.

**Assignments** lists every assignment behind the skill, oldest due date first: graded work with its score, **Missing** work with the points it carries, and **Grade pending** work that was handed in and is waiting for an approved grade, whether or not its deadline has passed. A graded assignment that was handed in again keeps its last released score, with **Grade pending** beside it. Work inside a fellow's extension that has not been handed in is left out, because it is neither late nor waiting on anybody. This list is where development shows: a run of low scores on reading a traceback that became full marks in October is visible there and invisible in a single figure. A graded title opens the fellow's work in that course with its feedback showing; a pending title opens the work that was handed in; a missing title opens the fellow's work in that course.

A skill that holds sub-skills ends with **Sub-skills**, one row per sub-skill with its figure, its missing work and its bar, as on the tab, and each sub-skill opens the same page for itself.

### Performance: who needs support

The **Performance** tab of the Fellows screen lists every fellow on the roster with their attendance and work colored against the program's bars. It opens with the fellows who have the most red cells at the top, so the fellows to talk to today come first instead of somewhere in an alphabetical list. Fellows never see this tab or any of its colors.

#### Choosing the dates

**Every column counts the same dates.** The **Filters** above the table set them: **Last week**, **Last 2 weeks**, **Last month** or **Whole term**, or any range you type into the dates beside them. Each preset counts back from today while the program is running. The range can never reach past the program's last session or last deadline, because there would be nothing to count there, so once a program is over its **Last week** is its final week. The table opens on the last two weeks, or on the whole term once the program is over.

#### What the columns measure

**The columns measure four things,** and in every column a higher percentage is better.

- **Attendance** and **On-time Arrivals** are the sessions attended and arrived at on time.
- **Deadlines Hit**, **Assignments Submitted** and one **Graded … Completed** column for each kind of work appear twice: once under **All courses**, which adds up every course shown, and again under each course.
- **Understanding**, under each course, is the average level of the checks for understanding the fellow answered in those dates. Understanding is never colored.

**A program that asks for the GCF adds a GCF column**, described under [GCF](#gcf).

#### Red and green cells

**Every colored cell is a percentage read against the program's bar for that figure.** A cell is **red** under its bar and **green** at or over it. A work cell is colored as soon as one assignment sits behind it, so a fellow's first project or assessment is read the day it is graded. An attendance cell has **no color** when fewer than 4 sessions sit behind it. Hover a cell to read its rule.

**The Red Cells column counts each fellow's red cells.** A fellow with **0** is meeting every bar the filters read. A **—** means no cell on the row is colored: fewer than 4 sessions were held and nothing was due or graded in these dates, so nothing has been measured yet.

**The table opens with the most red cells first**, then the lowest share of deadlines hit, then the lowest attendance, and a fellow with **—** comes last. The **Red Cells** heading carries the sort arrow when the page opens. Any other order is chosen as described in [Sorting a table](#sorting-a-table).

#### Setting the program's bars

**Each program sets its own bars**, in the **Bar for each figure** section of the program's Settings screen. There is one bar for each figure: Attendance, On-time Arrivals, Deadlines Hit, Assignments Submitted, and a Graded … Completed bar for each of assignments, projects and assessments. Every bar starts at 75 percent, except projects and assessments, which start at 100 percent, so a single incomplete project deliverable or assessment part is red. Any instructor of the program can change them.

**A change recolors every date range, earlier ones included**, because the bars are read each time the page loads, and it changes the flags on each fellow's **Last few weeks** card the same way. **How does this table work?** lists the program's bars.

#### The Performance Summary

**The Performance Summary above the table** says, for each colored column, what share of the fellows with a figure in it are meeting the bar. It has one column for **All courses** and, when more than one course with released work is shown, one column for each course, so you can see whether fellows are doing better in one course than another. Attendance belongs to the whole program, so its rows have no course columns.

#### The Median and Distribution rows

**Two rows above the fellows summarize each column**, and stay at the top whatever the sort.

- **Median** gives the middle figure in the column, across every fellow with a figure there.
- **Distribution** draws each of those fellows as a dot, placed in steps of 5% of the column and colored as their cell is: red, green, or gray where the cell has no color. Holding the pointer over a cell counts the red, green and gray dots.

**The Distribution row shows how far under the bar the red cells sit**, which the Performance Summary's count cannot. Four fellows just under a 90% bar and four fellows near 50% are both "4 of 20", and they call for different conversations. Nothing marks the bar or the median in this row, because the colors already say who is under the bar.

**Red Cells and Understanding have both rows too.** The GCF column has neither, because "1 of 2 sittings" is not one number to place on a line. A downloaded CSV keeps the Median row and leaves the Distribution row out.

#### Arrows for a fellow who has moved

When the dates are anything other than the whole term, a figure at least 10 points above the fellow's own whole-term figure carries **↑**, and one at least 10 points below carries **↓**. A figure about the same as usual carries nothing, so the arrows point at the fellows whose last few weeks differ from their term. Hovering any cell shows the fellow's whole-term figure. The arrows never change a cell's color.

#### Narrowing the table

**Three filters narrow what is colored and counted:**

- The dates set the days counted.
- The measure filter leaves measures out, so you can ask who is under the bar for attendance and deadlines alone.
- The course filter reads only the courses you choose.

The cohort picker narrows the roster as it does everywhere else. **How does this table work?** beside the table restates these rules on the screen.

### Cohorts, and splitting the marking

**Cohorts** is a section of the program's Settings screen, and cohorts divide the roster between instructors. Create one — "Cohort A" — place fellows in it, and the cohort picker narrows triage, the gradebook, the coursework list, and an assignment's queue to just those fellows. If you and a co-teacher split a roster, set your cohort once and **every course of the program** defaults to your half.

**A fellow is in at most one cohort**, so the screen is a card per cohort with that cohort's fellows listed inside it in alphabetical order. The first card is **No cohort**, and it is always there, because somebody who joined by the link in October and was never placed is invisible to every instructor working a cohort — this is the card that names them.

Each cohort card carries how many fellows are in it, a **Rename** and a **Remove**, and every fellow listed has a **Move to** that sends them to another cohort. Every change is saved as you make it. Removing a cohort puts its fellows back in No cohort, and **Reset** does the same for every cohort at once, leaving the cohorts themselves in place.

A cohort grants nothing and withholds nothing. Anybody who instructs the program can still grade anybody's work — which is what lets a colleague cover for you.

### Teams, and work handed in together

**Team sets** belong to a course rather than to the program, and they are not cohorts. A cohort is a filter you pick and fellows never see; a **team** hands in one piece of work and receives one grade, and everybody on it can see who else is on it.

**Teams** on a course's sidebar is where they live. Make a set — "Unit 3 project teams" — and then **Create teams** inside it. There are two ways to fill a set:

- Ask for a number of empty teams and place each fellow by hand.
- **Distribute evenly**: say how many fellows a team should have, and tick **Keep cohorts together** if each cohort should be teamed among itself. The screen works out how many teams that makes, makes them, and deals everybody onto them at random. It never makes a team of one — 19 fellows in twos is eight pairs and one three; 5 in threes is a three and a two. Press it again to reshuffle: it reuses the teams already there, adds only what it needs, and tells you if any are left empty.

Make one set per project: the same fellows divided differently for each, with an earlier project's arrangements sitting in their own set rather than cluttering anything.

The collapsed row tells you what you need before publishing: how many teams, how many fellows are placed, and — in amber — **how many are on no team**. Somebody on no team of the set an assignment is handed in by has nothing to accept at all, and this is the last screen that can say so before they notice it themselves.

**Once work has been handed in through a set, its teams are fixed.** Fellows already on a team stay where they are — moving one would put them in line for work their new team already handed in, or take them off work their old team's grade describes — and Distribute evenly is off.

A fellow on **no team** can still be placed, which is how a late arrival joins. Until then they accept and hand in the assignment **as themselves**, on a row of their own that is graded on its own, and that row stays theirs if they are placed afterwards. The extensions sheet lists those fellows beside the teams. For a different arrangement, make a new set and point the next assignments at it.

A set an assignment is handed in through cannot be removed, and neither can a team that has handed work in: their submissions name them and carry released grades.

### Attendance

**One check-in a day for the whole program**, however many courses somebody is taking. A fellow arrives at the building once, so there is one morning to open and one code to type — where before, three courses meeting on a Tuesday meant three sessions and three codes saying the same thing.

**The Attendance screen has three tabs, in the order they are asked about:**

- **Today** is the morning's board.
- **The whole term** is the record: the grid and the export.
- **Schedule** is which days exist — the rule, the calendar it produces, and the printable codes.

Everything about attendance is on this one screen; the program's settings screen is about what the program is and who runs it. Each tab has its own address, as the Fellows tabs do, so you can bookmark The whole term, send a colleague a link to the Schedule, or open any tab from search.

#### Setting the schedule

**Say when the program meets, and every day makes itself.** The **Schedule** tab holds everything about which days exist. Under **Class meets**, give a first day, a last day, the weekdays the program meets and what time class starts. Every meeting day from today onward becomes a session with its code already made:

- Check-in opens two hours before class.
- Being on time is measured from the start time.
- The code stops working eight hours after the start time.

Nobody presses anything, on any morning. Before you save, the screen says how many days it is about to make and how many it will remove.

**The two hours before class are the point.** Fellows arrive early, and until now the ones who did could not sign in until somebody opened the day — so the most reliably early people were the ones left waiting. An arrival before class counts as present, and the minute they arrived is recorded either way.

#### Starting check-in without a schedule

**Or press Start, as before.** A program with no schedule works exactly as it always did: press **Start check-in** on the Attendance screen and a four-digit code appears with a **Copy** button beside it.

Either way, give the code out however costs you least: read it aloud, paste it into the Zoom chat, put it on your first slide, or press **Project the code** for a full-screen page to put on a projector or share into Zoom. Fellows type it on their dashboard or on their own attendance screen, already signed in as themselves.

#### Changing which days the program meets

Under the Schedule tab, **The program's days** is a calendar you page through month by month:

- A filled square is a day that was held and whose record is in.
- A dashed square is a day scheduled ahead.
- A plain number is a day the program does not meet, so a holiday in the middle of a working week is a hole you can see.

Open any day to read or correct it, or to remove that one day.

**Remove the days you do not meet.** **Remove days** above the calendar takes out a single day or a whole break at once: choose a first day and the last day follows it, so one Tuesday costs one field. A day somebody has already checked into is kept rather than destroyed, and the screen names it. A holiday nobody removes in time opens itself, takes no check-ins, and marks the whole roster absent. That shows up as a column of red on the term grid, and removing the day afterwards takes those absences with it.

**Add a day the calendar has none for.** A blank square today or later is an offer: press it and a dialog says what the day will look like before you make it. That is how a holiday that turned out not to be one comes back, and how a make-up Saturday is added.

**Write up a day that has already passed.** The calendar reaches back to the first day under **Class meets**, and a past meeting day with no session is a link to that day's screen. Press **Start check-in** there and the day becomes a session you can fill in by hand. That is how a program set up in the LMS after it began gets its first weeks recorded: open each missing day in turn, mark everyone, and move to the next.

#### Printing the coming codes

**Three weeks of codes print on one sheet.** **Print the coming codes**, beside the calendar, gives a page for the people who open the building before an instructor arrives. Choose the day the sheet should start on, and it lists every day the program meets from there through three weeks later, each with its four-digit code. A full Monday-to-Friday stretch is fifteen rows, and a stretch across a break is fewer, because the sheet prints the mornings that exist rather than a fixed count.

Print at the end of a Monday, start the sheet on the Tuesday, and it is still good on the Monday three weeks after. The sheet says to give out today's code only, and that replacing a code or removing a day makes that row wrong.

#### The code

**The code does not change, and that is what makes a late arrival somebody else's problem rather than yours.** It works until check-in closes, so a fellow who sits down at twenty past reads it out of the chat or asks the person next to them. You never have to stop the lesson to put a code back on screen, and you never have to give the shared screen over to it in the first place.

If a code reaches somebody who is not in class, press **Has this code got out?** and replace it. The old code stops working immediately, and you give the new one out the same way you gave out the first.

<details>
<summary>Why a check-in needs both a code and a sign-in</summary>

Two things prove two different facts, and separating them is the point: the code proves somebody was in the room or on the call at that moment, and being signed in proves who they are. This replaces a Google Form where one short code did both jobs and a picklist meant anybody could submit as anybody.

</details>

#### Running a morning

**The board fills in live** while the session runs — who has checked in, who has not, and four counts across the top. Beside the board, every fellow has four buttons: Present, Late, Absent, Excused. Phones die and people are in the bathroom, so correcting a row is one click, and the screen says in words whether a mark came from the fellow or from you.

**Give several fellows the same mark at once.** Tick the box beside each fellow, or the box beside a group's heading to tick everyone in that group, and a bar above the list offers Present, Late, Absent and Excused. Pressing one gives every ticked fellow that mark, exactly as pressing their own button would. A fellow who already has that mark is left as they are, so a fellow's own check-in is never relabeled as yours. Writing up a past day is usually two steps: tick everyone and press Present, then correct the few who were not there.

**Arriving in the first five minutes is on time**, and a program can set its own number on its Settings screen. There is one number for the whole program, because there is one morning. A changed number applies to sessions started from then on and never rewrites a morning already recorded.

**A session ends when you press End, or eight hours after it started, whichever comes first.** **Extend** buys another thirty minutes as often as you need. The eight-hour limit exists so a session nobody closed does not leave a working code alive until the next day. Ending a session writes down who was absent; **Reopen** puts it back and clears exactly those absences, keeping every check-in and every decision you made.

**Started one by mistake?** Delete it, as long as nobody has checked in — a session on the wrong date would otherwise mark the whole roster absent for a day they were never expected.

**No cohort filter on Today, unlike most instructor screens.** Attendance is taken for everybody present, and a remembered filter would have the morning board reading "11 of 15" — a number that is wrong about the room while looking entirely correct.

#### Jumping to a date

**Jump to a date**, on Today and on every day's screen, opens the Schedule tab's calendar in a dialog, held days and scheduled days alike. Any square with a session opens that day's screen — to correct a past morning, or to read a coming day's code. A past meeting day with no session opens too, so it can be written up. The calendar opens on the month of the day you are looking at, so working through October one day at a time keeps you in October. **Today**, above the calendar, is the way back to today's board.

#### The whole term

**The whole term** is the second tab: a grid of every fellow against every session. Clicking a date opens that session to correct it, and an **Arrives** column beside the rate says when each fellow usually checks in. The grid downloads as a CSV with one row per fellow per session, and a column saying whether each mark came from the fellow or from staff.

**Each column of the grid says how many turned up.** A rate per day sits at the top of the grid, under the date and above the fellows, so one bad morning in a term is visible without counting a column of letters. The dates stay put as you scroll down the roster.

**The grid opens on the last two weeks**, in first-name order. A term is sixty columns and the ones you want are the recent ones, so the grid draws the latest session's week and the week before. The double arrow between the term's figures and the first date brings the earlier dates in, and the same arrow puts them away. The rate and the counts beside each name are for the whole term whichever is showing.

**The cohort picker** above the grid narrows this tab the way it narrows the gradebook. The grid and the download both follow it, so a file you download describes the fellows you were looking at. Today is never narrowed, because attendance is taken for everybody in the room.

Who to talk to about their attendance is read on the **Performance** tab of the program's **Fellows** screen, which opens on each fellow's last two weeks rather than the term's rate, because somebody at 88 percent who has missed this week is the person to call today.

#### Arrival times

**When somebody arrives is the other half of the record, and it answers a different question from whether they turned up.** A fellow marked present at 10:47 every Monday has a perfect attendance rate and a problem. So each fellow's average check-in time is reported overall and by day of the week — "on average they check in at 10:20 AM, but on Mondays at 10:47 AM". It appears on this screen for everybody at once, on the fellow's record when you open one, and on the fellow's own attendance page so they can read it before you mention it.

Three rules make that figure safe to quote:

- **Only mornings they checked in are counted**, so an absence neither raises it nor lowers it.
- **The day of the week comes from the session** rather than from the moment they typed the code.
- **A weekday with fewer than three check-ins shows no average at all**, because a mean over one morning is a number somebody would repeat.

#### Excused absences, and fellows who join late

**An excused absence counts neither for nor against a fellow.** It is left out of every attendance figure — the fellow's rate, each day's rate, the Performance tab, and the warnings about who is often absent or arriving late — and counted on its own in the grid's E column. So excusing a fellow for a hospital appointment leaves their rate where it was.

**Every fellow on the roster is measured against every session, whenever they joined.** A fellow who joins after the program has begun is excused for the days before they arrived: open their record, and on its Attendance tab use **Excuse days** over that stretch. Until then, those days count as missed.

### GCF

**GCF is a program requirement, and it is off until you turn it on.** In the program's Settings, the **GCF requirement** card holds a switch, a **proctored score to reach** (389 to start), a **mock score to reach** (600 to start), and how many **passing sittings** a fellow needs (2 to start). A proctored sitting at or above its score, or a mock sitting at or above its score, is one passing sitting. A sitting with an integrity flag never counts. While the requirement is off, GCF appears nowhere in the program: not in its menu, its Performance and Trends tabs, a fellow's record, a coaching form, the Themes summary, or the fellow's own screens.

**GCF** in the program's menu, between Attendance and Settings, lists every fellow's sittings, the best and latest of each kind. **Import** reads CodeSignal's export in your browser: tick which assessments are the GCF, match any address that did not match a fellow on its own, and commit. Importing the same file twice changes nothing. **Record** adds or corrects one sitting by hand, with a note to explain an integrity flag, which the fellow can see.

**On the Performance tab** a GCF column shows passing sittings out of the smaller of the sittings taken and the number needed, so a fellow who has sat once and passed reads **1 of 1** and is green, and one who has sat twice and passed once reads **1 of 2** and is red. It counts the fellow's whole record whatever the dates, and a red GCF cell counts under Red Cells like any other. **On the Trends tabs** it counts passing sittings against the number needed by the end, and counts as one of the figures on track once that number is reached.

### Coaching a fellow

Open a fellow from the roster and their record has five tabs under their details. Each tab is at its own address, so a link can name one and the back button returns to one, and each has an **On this page** list beside it — or a rail of bars at the right edge on a narrow screen — that jumps to its sections.

**The fellow switcher under their details keeps the tab you are on.** Choosing another fellow from Skills opens their Skills tab, and from one skill's page opens the same skill's page for them. On Trends, the courses shown and any totals you corrected carry over too. From a coaching session, which belongs to one fellow, the next fellow opens on Coaching.

#### The tabs of a fellow's record

- **Performance** takes one area at a time, each starting with its last few weeks.
- **Attendance** shows their recent mornings and when they arrive, then the term's figures. Beneath them is the same **calendar the fellow sees on their own Attendance screen**, square for square, so you can see which mornings they missed, arrived late to, or were excused from, and the two of you can look at the same square in a conversation.
- **Coursework** is one row per course: where they stand on the whole course, and beneath it that course's recent work and recent checks for understanding. The checks reading says how many of their last five checks they answered, how many ended Blocked, and whether they asked for help on those. Unlike attendance and work, it never turns red, because a check is an honest reading rather than a verdict. Last, in a program that asks for the GCF, is their **GCF** history.
- **Trends** is three readings of the fellow: **Whole program**, each figure across the year and where it will finish; **Last few weeks**, attendance, work and understanding over a recent window in one card, the same card every coaching session opens with; and beneath them **Themes**. Whole program and Themes are described below.
- **Skills** is their figure in each graded skill area, described under [Skills](#skills).
- **Coaching** is what passes between a coach and a fellow: what the fellow wants to raise next time, their goals, coaching sessions, and notes, each section saying plainly who can read it.
- **Tutor** lists the fellow's conversations with the Tutor across the program's courses, so you can read what they asked and what they were told.

#### Correcting a fellow's name

**You can correct a fellow's name from here.** Signing up fills the name from a GitHub login or an email address, so a roster opens with `bspector` and `amina.k` on it until somebody fixes them — and the fellows who never notice are the ones who never open their Profile screen. The pencil beside the name is the fix.

The name is the one thing on this page that is not about this program: a person has one name, so changing it changes what they are called in every course, every gradebook and on their own screen, and it replaces a name they may have chosen themselves. The dialog says so before you save.

#### Running a coaching session

**Start a coaching session** and you get a form built for the conversation. If the school keeps more than one coaching form, it asks which to use first, with the usual one already chosen; the session keeps that form however the form is changed afterwards.

Every session opens the same way:

1. **Set the session date** at the top to the day you actually meet. The date is what the session is listed under on their record and in their coaching history, and it is fixed once you complete the session.
2. The fellow's **Last few weeks**, exactly as their record shows them and for you only. None of it is recorded, and the fellow does not see it.
3. A strip showing exactly the figures the record shows — attendance, and each course's completed, missing, and late counts. **What you are both looking at is what gets recorded** when you complete the session, dated, as a snapshot the fellow keeps.
4. The form itself, section by section as an admin wrote it under **Admin → Coaching forms**.

The form holds questions answered in text, on a scale, by choosing from options, or with a yes or no, and beside them the parts of the record the form shows: **what the fellow wants to discuss** (the topics they have added from their own Goals page, each with the date they added it), their goals, their GCF history, or their attendance calendar. Every question says beside it who reads the answer: **Staff only**, or **Shared with the fellow on completion**.

The school's standard form opens with a staff-only **Pre-session notes** field for your observations, trends and the questions you want to be sure to raise. Then come a 1–10 temperature check, a set of check-in prompts, a place for your own notes, and a section for revisiting the goals they already set — what has moved, what shows it, and what to adjust — with their goals listed underneath.

Start the session days early if you like: a session is a draft the fellow cannot see until you complete it, and the snapshot is taken only then. Everything you type saves on its own.

#### Goals in a session

**The goals belong to the fellow, and the session is where you talk them through.** Their goals appear on the form beside your questions: you guide somebody to set one, or to move where they say they stand, and they do it on their own screen. Nothing on this page edits a goal.

**Open a goal to read the plan behind it** — what success looks like to them, the skills, habits and mindsets they are after, and what they said they would do before the next session — **and the updates they have written under it**: progress notes in their words, with any files they attached, which you can open. The same rows, opening the same way, are on the Coaching tab of their record, so preparing for a conversation and having it show you the same words. A goal is named by the fellow now; the competency it is about, if any, sits beneath the name.

**Write to them under a goal.** Open a goal, on the form or on the record, and there is a conversation beneath it: a comment from you — "Can you add a timeframe?" — which the fellow sees on their Goals page with a count on their sidebar, and can answer there or by changing the goal. You can reply in turn.

The author of a comment can edit it at any time, which marks it **Edited** for both sides without notifying anyone, or withdraw it, which leaves "Withdrawn." in its place so that a reply beneath it still answers something. Nothing about the conversation is logged: the other side reads it the moment it exists.

#### Completing or discarding a session

**Completing a session shares the snapshot, and any answers the form marks as shared.** Until then the session is a staff-only draft the fellow cannot see. Completing it gives them the dated figures, and beneath those the questions marked **Shared with the fellow on completion** with what you wrote under them, and closes the form to further editing. The confirmation names how many answers they will see. The temperature check and every other answer stay staff-only for good, and their goals are unaffected either way.

**Each session on the record names the form it was run through**, beside its date, as the form was called that day — so a first-session conversation and a mid-term one are told apart down the list, and a form renamed or deleted since changes nothing here.

**Started one on the wrong person?** **Discard** it. A draft goes entirely, the fellow never saw any of it, and their goals are untouched. Discard is offered on drafts only — once a session is completed the fellow has read its snapshot, and taking that back is a different thing from throwing away a form nobody saw.

#### Downloading a fellow's coaching history

**Download CSV** beside the sessions on a fellow's record gives their whole coaching history as a spreadsheet: one row per session, oldest first, with the form, the temperature, every answer under its question, and the attendance and per-course figures each completed session recorded.

Sessions run through different forms share the columns their forms have in common, and a session that was never asked a question has an empty cell under it. A session still in progress is a row marked "In progress" with its figures left empty, because it has not recorded any. The file holds the staff-only answers, so treat it as you would the record itself.

#### Discussion topics and notes

**What they want to discuss** is the first section of the Coaching tab: the topics the fellow has added from their Goals page, in their words and in the order they wrote them, each with its date. The topics are the fellow's to keep or remove, and the dates are how you tell what is new since the last conversation. The same list is at the top of a draft session form.

**Notes** are the last section: free-form markdown observations, never shown to fellows. A fellow may still ask to read their record, so the section says what to write: what happened and what was decided, as you would say it to them. Who wrote, edited, or deleted a note is logged — the words themselves never are.

#### Whole program trends

**Whole program** opens the Trends tab. Each of the seven figures the program sets a bar for is drawn as a line across the year: its whole-term share at the end of every week so far, then two dashed lines to the program's end, one at the pace of the last four weeks and one for a perfect record from today. Where the fellow is under a bar today, a dot on the bar marks the earliest date they could meet it. Hover the chart, or use the arrow keys, to read any week.

Projects and assessments are too few for a line, so each piece of work is a box instead: complete, incomplete, waiting, or expected later.

Under each figure's title is the same count its cell shows on the Fellows › Trends table, and under the chart a sentence says what the count means, such as "They can have 15 more absences among the 80 remaining sessions and still reach 75%. At the recent pace of 70% they would have about 24 more, 9 too many, finishing at 70%."

For Assignments Submitted and the Completed figures, the sentence also compares how many the fellow has handed in, or had graded complete, each week lately with how many a week the bar takes. When the work still to come cannot reach the bar alone, it says how much earlier work must be handed in late or resubmitted. A piece of work counts as complete from the moment a grade saying so was released, so a fellow who fell behind and caught up shows both.

**Sessions still to come are counted from the schedule; work still to come is estimated** from the rate it has come due so far, and the totals for the year can be changed in the boxes above the charts. A changed total and the course filter are kept in the address, not saved, and running courses are counted unless you choose others.

#### Themes

**Themes** sit on the Trends tab, beneath the card: Claude's reading of the record, written for you before a conversation, and never shown to the fellow.

**Generating a summary.** Choose which parts Claude reads — the figures and trends, their goals and topics, your sessions' answers, your notes, and their released feedback, all ticked to start with. Add a focus if you want one, such as "Compare against the goals set last time", and press **Generate**. About half a minute later you have three to six **themes**, most important first. Each theme:

- says whether it is **New**, **Continuing**, **Changed** or **Resolved** since the last summary
- names the one detail behind it
- ends with a question to ask

**Click a theme** to see how Claude got there: the dated records it rests on and how they add up.

**Each summary builds on the last one**: it reads the previous themes and then only what is new since, so the summary after next month's conversation picks up where this one left off.

**Correct it before you rely on it.** Edit any part of a theme, or remove one that is wrong, and the next summary treats your version as right — which also means anything you type into it is read by Claude next time. A summary may repeat a circumstance a coach wrote down, saying which note or session it came from, but it never guesses at one.

Earlier summaries stay listed beneath, and any of them can be deleted. Who generated, edited, or deleted a summary is logged, never its words.

### Triage: what is waiting on you

**Triage** is the first screen of a course and answers one question — what do I do next. From top to bottom the screen holds:

- **Unread comments** — questions fellows have written on their work. They come first because a fellow with a question is stopped until somebody answers, while work awaiting a grade is finished work sitting still. **Mark resolved** takes a question off the list when it needs no written answer, such as one already handled in person.
- **Grade all ungraded submissions** — a button that opens one queue holding every ungraded submission in the course, across all of its assignments.
- **Past due** — assignments whose due date has passed.
- **Not yet due** — assignments due later. Assignments with no due date come last when the list is ordered by due date.
- **Resubmissions** — work handed in again after a grade was released. These fellows already have feedback, so grade the first submissions above before these.

Triage is one course at a time, on purpose: what you should do next depends on which course you are teaching this hour. The cohort picker narrows it further, to the fellows you grade.

#### The figures on each row

**Each assignment's row carries up to three figures** about its submissions that are waiting for a grade:

- **The yellow figure**, beside a page icon, is how many are waiting.
- **The red figure**, beside a clock with an alert mark, is how many of those were handed in late. It is left off when none were, and a fellow who met an agreed extension is not counted as late.
- **The grey figure**, beside an hourglass, is how many days ago the oldest of them was handed in. For a resubmission the days are counted from the last time the fellow resubmitted or pushed to it, so a resubmission the fellow keeps pushing to shows fewer days than it has actually waited.

On a narrow screen each figure is the icon and the number alone, in the same colors.

#### Sorting and folding the piles

**Sort**, beside the filter, changes the order of the assignments inside each pile:

- by due date with the oldest first (the order the screen opens in)
- by due date with the newest first
- the most submissions first
- the most late submissions first
- the longest-waiting submission first

Your choice is remembered for each course, in the browser you made it in, and **Grade all ungraded submissions** opens its list with the assignments in the same order.

Only piles with work in them appear; an empty pile is left off the screen. Each pile can be folded closed from its heading, and every pile is open again the next time you visit.

#### Questions by Slack

**A fellow's question can also reach you as a Slack DM**, once you turn that on from your Profile — immediately, or as a digest of the questions still waiting, at the hour and on the days you choose. A second setting there sends you a summary of everything in your grading pile, across all your courses, on the days you choose. See [Slack notifications](#slack-notifications); the digest and the questions list read the same rule, so neither shows a thread the other would not.

#### Where a course's name leads

Because Triage is the first screen of a course, it is also where a course name takes you. Clicking one in the sidebar from a program's roster, from the program list, or from anywhere else outside a course opens that course's triage. Clicking one while you are already inside a different course keeps the screen you are on instead — from one course's gradebook, another course's name opens *its* gradebook.

### Grading

Open an assignment to get its **queue**: every fellow down one side, the work and the review pane on the other, with tabs for All, To do, and Graded.

#### The queue, and a fellow's record

From a fellow's name anywhere you get the other axis — **one fellow's whole record in this course**, every assignment including the ones they never started.

A second screen, reached from the roster, is about the *person* rather than the work: their attendance, their cohort, their GCF results, and a row per course of the program. Its **Last few weeks** card, on the Trends tab, is a recent window rather than the term: the last few mornings by the same rule as the attendance screen's list, when they arrive in the morning, overall and by weekday, and whether each course's work has slipped, by the same rule as the gradebook's list.

**All ungraded submissions** is the same queue given a longer list: every submission in the course that is waiting for a grade, whichever assignment it belongs to. Open it with **Grade all ungraded submissions** on Triage, or choose it in the assignment picker above a queue. It follows the cohort picker, so it holds your half of the roster when you have chosen a cohort.

#### Sorting the queue

**Sort**, above the list in a queue, changes the order of the submissions: by status (the order a queue opens in, with work waiting for a grade first), by when the work was first handed in with the oldest or the newest first, or by name. Work still to grade always stays above work already graded, and each of those two groups is sorted on its own.

On **All ungraded submissions** the menu orders the assignments instead, with the same five choices as Triage, and it shares the choice you made there; the submissions under each assignment stay in the order they were first handed in.

Previous and Next in grading mode follow the order you chose, and the choice is remembered for every assignment's queue, in the browser you made it in.

#### When work was handed in

Each row in a queue says how long ago the work last changed, such as "3 hrs ago". Hold the pointer over the row to read the exact times. The first line is when the fellow first handed the work in, which is the time a **Late** badge is judged against. A second line, **Latest activity**, appears when the work changed after that, for example when the fellow handed it in again.

#### Answering a fellow's question

The review pane has a **Comments** tab holding the conversation about that fellow's work, and the tab shows a dot when a reply is owed. A fellow can write there before handing anything in, so the tab is present whether or not there is a report. Write your reply in the same place; the fellow reads it in their own assignment panel. A task's pane holds the same conversation, so you can say why you sent a task back.

You can edit your own comment at any time with the pencil beside it, which marks it **Edited** for both sides; the fellow is not notified of an edit.

#### Reading the work beside the grade

What the grade rests on gets a column of its own, and holds its place while the score and the feedback scroll past it — reading and writing about the work are one task, and they belong on the screen together. That column holds whatever the submission has:

- a PDF or an image handed in
- a Python file, syntax-colored with line numbers, read on the screen rather than downloaded and opened in an editor
- a Google Doc, Sheet or Slides deck a student linked, read in place rather than in another tab
- the changed files of a pull request, with the diff of each one
- the address of a link this application cannot show
- where none of those exist yet, **How this score was reached** and the test evidence, beside the section report rather than under it

**The two columns appear on their own** when the review pane is wide enough to hold both, and the screen returns to a single column when it is not. There is no setting: the pane either has the room or it does not, and the preview's own **Hide** is there for when you would rather have the width. The score and the feedback stop widening once they are comfortable to write in, so a bigger window shows you more of the student's work rather than more space around your own writing.

**To change the split**, drag the grip on the line between the two columns: left gives the grade more room, right gives it to the work. The width you choose is remembered in your browser for every student and every assignment, and a double-click on the grip returns it to the default.

**A PDF** opens fitted to the width of its column, with the browser viewer's own row of buttons put away. Scrolling moves through the pages, ctrl+scroll changes the size, and **Download** is above the document where it always was.

**A Python file** is drawn as code with its line numbers beside it, and selecting a block copies the code without the numbers. Nothing runs it: it is text on a screen, and **Download** is in the same place.

#### Reading the code without leaving the review

For an assignment collected as a repository, the column beside the grade lists every file the student changed and shows the diff of each, syntax highlighted, with line numbers on both sides. Where a line was edited rather than rewritten, the characters that changed are shaded darker than the rest of the line, so renaming `isEmpty` to `isAlive` points at the two words instead of leaving you to compare the two lines by eye.

- Up to five files open on arrival, which is most submissions. Past that they start collapsed as a list of names, and **Expand all** opens them.
- A committed lockfile sorts to the bottom, labeled, and never opens on its own.
- Every file links out to itself on GitHub, which is where a binary file, a very large diff, and anything past the five-hundredth line of one file still have to be read.

When a student has merged pull requests, the card says how many, because the pull request on GitHub then shows only part of the work.

<details>
<summary>Where the diff starts</summary>

The diff runs from the template that student started from, which is the first commit of their repository, to their current commit, so it holds all of their work even when they committed to their own `main` or merged a pull request before review.

</details>

#### A linked Google document

Where a student hands in a Doc, a Sheet, or a Slides deck, it is embedded in that column read-only. The address is still printed above it, because handing in the instructor's template instead of your own copy is the commonest mistake on this kind of assignment and the two differ only at the end of the URL. The embedded view needs the document to be shared with anyone who has the link. If Google asks for access instead, the card says what that means and who can fix it.

#### Grading mode

**Grading mode** is the way to give the work that room on a laptop. It puts away the application sidebar and the list of fellows, leaving **Previous**, **Next**, your place in the list, and a dropdown of every name in it for going straight to one. Movement and the dropdown both follow whatever the search box, the cohort picker and the tabs are showing. Leaving grading mode puts everything back the way you had it.

#### Running the tests

For a code assignment, **Run tests** executes *your* tests, from the template repository, against the student's code, in a sandbox with no network access and no credentials in it. Students never have write access to the template, so the tests cannot be edited by the person being graded. The result is a pass rate and every failure's name and message. **A run that errored or timed out is never turned into a score of zero** — the screen says which happened.

#### Generating a report

**Generate report** gives the model:

- the rubric
- your answer keys
- the assignment's instructions file as the template holds it
- the files the student changed among those the assignment grades
- the verified test results
- the assignment's sections — each question, exercise or checklist item by name, with what it is worth and the skills it is tagged with

The model returns a summary and a score and feedback for every section. A pull request that changes none of the graded files gets no report, and the screen lists the files it did change. A pull request is read up to 80 files and 400 KB, and the notice above the draft names any file left out.

**A report is always a draft.** Nothing is posted and nothing counts as graded until you approve it. The review screen shows the summary first, then one line per section with its score box, its feedback and the model's reasoning for the score, grouped under the headings the assignment declares. **Preview comment** shows the whole report as the student will read it. Grading a short response by hand opens the same summary box and one line per question.

**Test results are an *input* to the rubric rather than the score.** Anything the report claims about tests, lint, or SQL output is checked against what actually ran, and a report whose claims do not match is held for review rather than shown to you as though it were fine.

#### Doing a screen's worth at once

A due date passes and a roster's work arrives together, so the queue and a fellow's record each have one button that generates a report for everything currently outstanding on that screen. The button covers exactly what is showing — narrow the list to one cohort and it offers that cohort's.

#### Editing a report

The summary and every section's score and feedback are editable in place. A score you type on a section is the only number you change: the section's heading in the comment, the total in the title and the score the gradebook records all follow it. Your edit is kept alongside the model's original rather than over it, so you can put the original back. Students only ever see your version.

#### Writing in Markdown

Every box that takes Markdown, here and anywhere else in the application, for instructors and students alike, shows the formatting as you type: `**bold**` appears bold, `*italic*` appears italic, and `` `code` `` appears as code, with the asterisks and backticks still there but faded. What is saved is exactly what you typed.

- Tab indents a line and Shift+Tab takes the indent back out. To leave the box with the keyboard instead, press Escape and then Tab.
- Pressing Enter on a bulleted or numbered line starts the next one, and pressing Enter on an empty bullet ends the list.
- Ctrl+Z (⌘+Z on a Mac) undoes any of it.

Beneath every such box is a link to the curriculum's Markdown guide, which opens in a new tab so nothing written in the box is lost.

#### Approving

One press does everything: it records the grade, decides complete or incomplete against the threshold, posts the feedback as a comment on the student's pull request, and shows it to the student. **There is no separate publish step** — feedback appears the moment you approve, and appears even if the GitHub comment fails to send.

Working down the **To do** tab, approving opens the next fellow still waiting, so a screen's worth of grading is a run of approvals rather than an approval and a click each time. On the other tabs the released report stays on screen, and a grade whose comment failed to send stays too — it is still outstanding work, and the retry is on it.

From the keyboard, Ctrl+Enter (⌘+Enter on a Mac) anywhere in the grade form asks to release, and Enter then confirms; Escape cancels.

Three things are refused rather than warned about, because each one would produce a wrong grade:

- approving the same draft twice
- approving a draft that describes a commit the student has since pushed past
- approving a report whose text states a different score than the one recorded

#### Grading by hand

**Grading by hand** is the same screen with an empty draft, and the form is already on it: a summary box, and one line per section of the assignment with an empty score box and an empty feedback box. Filling in either one opens the draft and carries what you wrote onto it — a score the moment you leave its box, a feedback box the moment you open it — so the total, **Discard this feedback** and **Release Feedback** appear on a bar fixed at the foot of the form as soon as there is a grade to release. Everything after that is identical.

A section left with no score or no feedback is refused rather than released as a zero. Opening a submission and leaving it alone opens no draft, a score typed and cleared out again opens none either, and nothing can open a second draft over the one you have started.

#### Writing the report yourself

Beside **Generate report** is **Write it yourself**, which opens the same empty form — a summary and one line per section, scored out of the same points — for when you would rather write the report than read the model's. **Generate a report instead** above the form takes you back as long as nothing has been written.

To replace a report the model already wrote, discard it first, and the choice between generating and writing appears in its place. The model's report is kept on record, out of sight, so what it cost is still counted.

**Grade again** appears only beside a report the model wrote. Generating adds a new report on top rather than replacing the one on screen, so offering Grade again beside your own writing would bury that writing underneath a second report still waiting for review.

#### A report you wrote, after the student pushes again

A report describes one commit, so once the student pushes past it, approving is refused. Beneath a report you wrote, **Start again from this text** carries every score and every word onto the newer commit in a new draft, so you can check them against the code that is there and release; the old draft is kept, out of sight. The button waits while your latest change is still being saved, so nothing you typed is left behind. Beneath a report the model wrote, the way through is generating a new one.

#### Grading a resubmission

**A resubmission is graded fresh**, and its feedback is a new comment rather than an edit of the first, so the two read in order are the record of what the student changed.

While you write the new round, **Previous feedback** beneath it lists every round the student was sent before, each opening to the scores and report they received, so you can check the new work against what you told them last time. The **Changed files** beside it start from the commit that previous review graded, so they show only what the student changed after reading it, and a Markdown answer shades only the new edits. **Since the template** switches back to everything on the pull request.

#### Deleting feedback that should not have gone out

**Delete** sits at the foot of a released grade and inside each earlier round on the **History** tab. Use it for feedback released by mistake, for a wrong round you have since corrected, or for a release made while trying things out. Before anything is deleted, a confirmation lists everything that will change, and **the deletion cannot be undone**. The fellow, or every member of the team, stops seeing that round in the LMS.

What happens to the grade depends on which round you delete:

- **An earlier round**: the grade stays as it is, because the newest round is the grade.
- **The newest round**: the round before it becomes the grade again. You choose **Graded** to take the work out of the grading queue, or **Resubmitted** to put it back in the queue for a new round. Resubmitted is chosen for you when the fellow has already handed in revised work.
- **The only round**: the grade is cleared and the work returns to the queue as handed in and ungraded.

The comment on the pull request and any Slack message about the feedback stay where they are, so delete the comment on GitHub yourself if it has to go. If a correction or another round is open on the submission, release or discard it before deleting the newest round.

### Section scores for one assignment

The gradebook gives each fellow one total for an assignment, and a total cannot say which question the class found hardest. **Section scores** is a table for one assignment with a row per fellow and a column per section, whether or not the sections are tagged with skills. Open it from the table icon on the assignment's row in Coursework, or from the table icon beside the assignment picker in the grading queue.

The first row is the **Average** of each section and of the total. Beneath it, a **Distribution** row draws each fellow with a score as a dot, so you can see whether a low average is the whole class or a few fellows who scored 0. Holding the pointer over a cell counts the fellows at each score, and a downloaded CSV leaves this row out.

Above the table, a summary names the section with the **highest average** and the section with the **lowest average**. Sections are worth different amounts, so the two are chosen by the share of its points each section's average earns: an average of 2 out of 3 is higher than an average of 5 out of 10.

**Which scores are read.** A fellow's row shows the review that is waiting for you to release where there is one, marked "draft, not released", and otherwise their latest released review, so you can read how the class did before you release anything. Where you changed a score, your score is shown. A fellow with no review yet is a row of dashes and is left out of every average. A review with a section still unscored shows the scores it has and a dash for the total, and a review opened with no scores yet does not replace the released one. The cohort picker narrows the rows, and a fellow's name opens their submission in the grading queue.

### The gradebook

Every fellow against every assignment of the course. Cells that have a score show it; cells that do not carry one of three marks — nothing accepted, accepted but not handed in, or handed in and waiting on you — with a legend above the grid. An amber dot means it needs you.

Both edges are totalled: a **Completed** row under each assignment title says how many fellows met its threshold, and a **Completed assignments** column says how many each fellow has finished. Removed fellows are in their own table underneath and count towards neither.

The **Overview** tab reads the whole course in one row per fellow: completed units per category, then three course-wide figures — completed assignments, handed in late, and missing — then what is waiting on you, and the course verdict. Every column header sorts, most-of-it first, and the late and missing totals are the same ones the CSV has always carried. The same three figures appear on each course row of a fellow's program record.

The Overview's late and missing totals are term-long, and they hide the fellow who finished every module in September and has handed nothing in for a fortnight. That fellow is found on the **Performance** tab of the program's **Fellows** screen, which opens on the last two weeks and colors red any share of deadlines hit, assignments submitted, or work completed in those weeks that is under the program's bar for it. The fellows with the most red cells come first, and an arrow sits beside each figure that has fallen well below their term. See [Performance: who needs support](#performance-who-needs-support).

**Download CSV** gives you the grid as a spreadsheet.

### Ending a course, and ending a program

**Archive a course** when it finishes. It stays fully readable to everybody who was in it, and stays in their sidebar labelled as archived, but nothing new can be handed in or copied into it. **Archive the program** when the whole year finishes: that reaches every course in it, the roster, and the attendance at once. Courses of one program finish at different times — a prework course ends in September while the fellowship runs to June — which is why both exist.

**Transfer ownership** hands the program to another instructor who already instructs it.

**Delete** is permanent, is the owner's alone, and is reachable only on something already archived. The two differ in what they leave standing. Deleting a **course** takes its assignments, submissions and grades and **leaves the roster** — everybody stays exactly where they were, in the other courses. Deleting a **program** takes all of that once per course, and the roster, the cohorts and the whole attendance record with it.

Each confirmation asks you to type the half of the name that is unique to the thing you are destroying: a course's **short name**, because a program runs the same courses every year; a program's **program**, because a program runs every year under the same name. Fellows' repositories on GitHub are not touched by either.

---

## What a student can do

### Joining your program

Your instructor sends you a link. Open it, sign in with GitHub, and press **Join this program**. It never joins you automatically.

**One link admits you to every course in the program**, and the screen lists them before you press anything, so you can see what you are agreeing to.

If it refuses, the message says which of these happened:

| What it says                                          | What to do                                                                                                                                                               |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The link does not work                                | It has been replaced. Ask your instructor for the current one.                                                                                                            |
| Your account is not on the list of expected fellows   | It names the account you are signed in as. If you usually use a different GitHub account, sign out and try again with that one. Otherwise ask your instructor to add you. |
| Somebody else used the place reserved for your account | Ask your instructor to check the list of expected fellows.                                                                                                               |
| The program has finished                              | It is archived and not taking new fellows.                                                                                                                               |
| You are no longer enrolled                            | Everything you handed in and were given feedback on is still yours to read. Ask your instructor if that is wrong.                                                         |

### The lessons

A course whose instructors have chosen a curriculum has a **Lessons** row under it in your sidebar.

#### Reading a lesson

The lessons open with every module listed on the left, where a module's arrow shows its chapters, and "On this page" on the right.

On a narrower screen the modules move behind a button, and the outline becomes a rail of short bars at the right edge, one per section, with the one you are reading dark. The rail opens into the list when you rest on it or tap it, and the heading of the section you are reading stays at the top.

- Links to other lessons open them in place.
- Every code block has a button to copy it.
- The magnifier at the top of a lesson makes its text Large or Larger, and the size is remembered on that computer.

#### Searching the lessons

The search box in the bar above the lessons finds the sections that match the words you type, and opens each at its heading. Code words such as `for` and `if` are looked for in the lessons' code rather than their sentences, so "for" finds `for` loops and not "for example", and "for loop" lists every section about loops with the `for` loops first.

#### Running code in a lesson

Every Python block has a **Run** button beside Copy. Pressing it opens the code in an editor with a terminal beneath, runs it in your browser, and takes what you type at `input()`.

- **Each block runs on its own.** A block that builds on code shown earlier in the lesson carries the earlier code it needs, which runs first. That code is shown folded above the block under "Earlier code this block uses", in the editor too, so you can open it to see what has to come before your lines.
- A block the author marked as not runnable has Copy and no Run.
- **Stop** ends a program that will not finish, and **Reset** puts the lesson's code back.
- An HTML block runs the same way in a frame, together with the CSS and JavaScript blocks that follow it, with a console under the frame. A JavaScript block on its own shows only its console.

The first run on a computer downloads Python once, which takes a moment. Nothing you run is saved.

### The Tutor

**Ask the Tutor**, in the middle of the bar above the lessons, opens a page where you can ask about the course's lessons in your own words: what a term means, why an example works, what to read next.

On an assignment, the **Tutor** tab of the panel does the same for the assignment, and it also reads the assignment's instructions and its template: a code assignment's README, or the text of a Drive assignment's Doc or Slides deck. The Tutor cannot see your own copy of the work, so paste the part you are asking about into your question.

#### How the Tutor answers

The Tutor answers from the course's lessons, with the words appearing as it writes them. Each answer:

- names the lesson and section to read
- ends with a **Check for Understanding** question
- lists the sections it is based on as references

When you ask it to explain a concept, it first asks what you already know or think about it, and explains from there in its next reply.

The question box is the same formatted editor as every other, with Edit as Markdown one button away. The latest question stays at the top of the window while its answer is read.

#### What the Tutor will not do

- **It does not write your assignment code**, even a line of it. Ask it what the idea is, and it asks what you would try first.
- A question about anything other than the course gets one sentence saying so.
- Each person can ask sixty questions an hour.

#### Who can read your conversations

Your instructors can read every conversation, and the chat says so. They read what you asked, and what the Tutor answered, on the **Tutor** tab of your record. Instructors have the same page from their own lessons, to see what it tells fellows; those conversations are their own.

### Your dashboard

Signing in lands you here, and it is the one screen that spans every course you are in. **Nothing on it can be dismissed** — handing the work in is what clears a deadline, handing it in again is what clears a second attempt, and marking feedback read is what clears a report.

#### Your week

At the top, **your week**: one row for each program you are in, with this week's mornings as squares and your attendance for the term beside them. There is one row per program rather than one per course, because there is one morning.

- Green is present.
- Green with a corner mark is late.
- Amber is excused.
- Red is absent.
- A dashed outline is a day the program did not meet.

On a morning your instructor has started a session, the row also carries the box to type the code into.

#### Your work

Then the work, in five lists:

- **Overdue**, first, because burying a missed deadline under a week of upcoming work is how it stays missed.
- **Needs another attempt** — work that came back below the completion threshold, the one you have been sitting on longest at the top. Reading the feedback does not clear this; handing the work in again does.
- **Coming up**, soonest first, with both the date and how far off it is.
- **Feedback to read** — work that passed and whose feedback you have not marked read, newest first. This is the only place the application tells you something new has arrived.
- **Started, not handed in**, quieter than the rest, because work you have taken up is work you already know about.

**Coming up looks a week ahead** unless you say otherwise. The picker at the top of the screen offers the next 3, 7, 14 or 30 days, and the browser you chose in remembers it for next time. Whichever you pick, everything beyond it that your instructor has handed out is on the course page, and on a quiet week the dashboard tells you how much of it is waiting rather than telling you that you are finished.

Graded work never appears as a deadline, including work that came back below the threshold. Resubmitting is a second go at work you already handed in, and calling it overdue would say you missed a deadline you met.

#### Checking in

**Checking in** is on your dashboard, in your week's row, and on your **Attendance** screen beside the program's name in the sidebar. Either works and both want the same thing: the four-digit code your instructor gave out for today — **one code, whatever you have classes in**. The code does not change during the session, so if you arrive late you can get it from the chat or from the person next to you rather than asking your instructor to stop. Neither screen says anything at all on a day the program does not meet.

**Arriving early counts as on time.** Where the program has said when it meets, check-in opens two hours before class and you can sign in as soon as you sit down. Before then both screens say what time the box will appear, so there is nothing to do and nobody to ask. Your week also shows the days still to come as hollow squares, so next Tuesday being a class day is something you can see.

Once you are in, the screen says so for the rest of the day. If it says **Late** and you were here on time, tell your instructor — they can change it. If check-in has closed and you missed it, the Attendance screen says that too, and the answer is the same: tell your instructor, because they are the only ones who can record it.

#### Your full attendance record

**Your full attendance record** is on that Attendance screen, in the sidebar beside your program's name. It says how many sessions you have been to and shows the whole term as a **calendar you can page through month by month**, in the same colors as the week on your dashboard. Grey is a session where nothing was recorded for you. An excused absence counts neither for nor against you, which the screen says rather than leaving you to work it out.

### Your due dates in your own calendar

Your **Profile** has an address you can add to Google Calendar, Apple Calendar, or Outlook once. From then on your calendar fetches it by itself, and **every deadline from every course you are in appears there** — including assignments published after you subscribed, and deadlines your instructor moves.

#### Adding it to your calendar

Press **Create my calendar link** and you get an address.

- **Copy** puts the address on your clipboard, which is what you need for Apple Calendar and Outlook.
- **Add to Google Calendar** opens Google with the address already filled in.

**Subscribe to the address — do not import a file.** Every calendar application offers both, a click apart, and the wrong one looks like it worked: importing copies today's deadlines in once and never updates again. In Google Calendar the right one is **Other calendars → From URL**; in Apple Calendar it is **File → New Calendar Subscription**. The **Add to Google Calendar** button on your Profile takes the correct path for you, and opening the address in a browser does not — a browser offers you the file, which is the import route.

The calendar arrives called **Marcy Lab School — due dates**, and you can rename it in your own calendar without breaking anything.

#### What it shows

Each deadline arrives as a half-hour block ending when the work is due, and the exact minute is in the title: *Due at 11:59 PM: swe-1-5-arrays*, with the course's name and a link back to the assignment inside it.

**It carries titles and due dates and nothing else.** No grades, no feedback, and nothing about what you have or have not handed in. That is deliberate, because the address is the only thing protecting it: anyone holding it can read your deadlines. Treat it as private, and do not paste it into a calendar the whole roster can see. If it goes somewhere you did not intend, **Replace this address** on the same screen makes the old one stop working immediately. You will need to add the new address to your calendar afterwards.

#### How quickly a change reaches your calendar

**A calendar checks for changes about once a day.** So a deadline that moves tonight may not show in yours until tomorrow, and this application is always the thing that is right about a due date. If something looks wrong in your calendar, your dashboard is the answer.

- **Google gives you no way to make it check now**, and nothing this application sends can hurry it — the feed asks to be re-read every twelve hours and Google decides for itself. If you need a change immediately, remove the calendar and add the same address again, which fetches it there and then; a subscription holds nothing of its own, so you lose nothing by doing that.
- **Apple Calendar and Outlook let you choose the interval**, down to a few minutes, which is worth knowing if you want your calendar to keep up rather than catch up.

### Slack notifications

Two things about your work produce a **direct message in the Marcy Lab Slack**: feedback on something you handed in is released, and an instructor writes on one of your submissions. The DM says what happened — the assignment, the score, an excerpt of the comment — and links to the place in this application where the whole of it lives.

**Nothing is sent until you turn it on.** The settings live on your Profile, directly below the calendar address, and both start at **Off** for everybody — this application will not message you in a workspace you share with your whole cohort because somebody decided for you.

#### Messages about your work

**The first setting is for things that happen to your work**: feedback released, and comments. Choose **immediately**, or a **digest** carrying everything since the previous one.

- Immediate messages arrive whenever the event happens, on any day.
- A digest arrives at the hour you pick, on the days you tick: every day, weekdays only, every day but Sunday, or just Tuesdays and Fridays. A digest after days you left unticked covers those days too, so nothing is lost by skipping them.
- A digest never repeats what you have already read here — feedback you opened last night, or a comment you read before 9am, does not appear in the morning.

#### A summary of what is outstanding

**The second setting is a summary of what is outstanding**, and it is either a **digest**, at the hour and on the days you choose, or off. There is no "immediately", because a pile of work has no moment to be immediate about.

- For a fellow, the summary lists what is due in the next seven days and anything already overdue, worded as your dashboard words it.
- For an instructor, it lists what is waiting in your grading pile, across every course you teach, broken down by cohort.

**A summary arrives only when there is something in it.** Nothing due and nothing missed means no message, rather than a cheerful one saying so.

#### Connecting to Slack

**Connecting to Slack is automatic.** The first time something is sent, your sign-in email is looked up in the workspace. If you use a different email in Slack, the Profile card says the lookup failed and takes the address you actually use — that address changes nothing but where your own notifications go.

#### For instructors

Instructors get the other half of the conversation: a DM when a fellow writes on work they graded or on a thread they have written in, at the same choice of cadence. An instructor's daily digest only carries questions that are **still waiting** at 9am — one answered overnight, or resolved on the triage screen, says nothing.

**An instructor's summary follows the cohort picker.** It covers whichever cohort you currently have selected, names that scope in its heading, and breaks the pile down by cohort. So widening the picker to look at the whole programme also widens the next morning's summary, which the heading tells you plainly rather than leaving you to work out.

The DM is a courtesy, not the record. Everything it announces is on your dashboard and in **Feedback to read** whether or not Slack delivered it, and turning notifications off hides nothing from those screens.

### Your course

Your sidebar groups your courses under the program they belong to, with **Attendance** beside the program's name — one check-in for the whole day, however many courses you are taking. Archived programs and ones you have been removed from stay there, labelled, and sort after the current ones.

A course page opens with a **progress bar** and a count — "7 of 9 complete". The bar has five parts, in the order work moves: not accepted, accepted and in progress, handed in and waiting, graded and incomplete, graded and complete. The colours repeat nothing the text does not also say, and **green means one thing: you met the completion threshold**. A graded assignment is blue until it is green.

Once an assignment is complete it stays counted, even if you hand in improved work afterwards. Asking for another look never takes a completion away.

Below that are the **modules**, in the order your instructor set. Every module shows, including ones with nothing in them yet, so you can see the shape of the course ahead of you. Assignments your instructor has not published yet are not there.

**Resources** sit under the assignments in each module — a reading, a note that opens in place, or a video that plays without leaving the page. None of them is graded.

**A check for understanding** sits beneath some resources: one question about what you just read or watched. Open it, write your answer — Markdown works, including code — and within a few seconds you see where it landed: **Blocked**, **Understands facts**, or **Making connections**, with two sentences on what your answer showed and what to think about next. It is not graded, and it is not about getting the top level every time; it is an honest reading of where you are, for you and your instructor. Tick **I'd like to go over this with an instructor** if you want to talk it through.

You can answer up to three times, with a wait between attempts that your instructor sets, so there is time to go back to the material or ask a question first. Every attempt stays on the page, so you can see how your understanding moved. After your third, you are shown what a strong answer looks like.

### Working on an assignment

Pressing any row opens a panel over the list, with the instructions, what you have handed in, and your feedback. The panel has an address you can bookmark or send to somebody.

#### Accepting

Only two kinds of assignment have an Accept button, and it is **inside the panel**, so you open the assignment and read what it asks before you accept it.

- A **code** assignment generates your own repository.
- A **Google Drive** assignment opens Google's own prompt to take your own copy.
- **A link or file assignment hands out nothing**, so there is no Accept — the first thing you do is hand in.

Accepting needs your GitHub account to be connected. If it is not, the course page says so.

#### Handing in a code assignment

Work on the **`draft`** branch, then open a pull request into **`main`** and add your instructor as a reviewer. **That pull request is the hand-in — there is no submit button.** Pushing more commits to an open pull request does not hand in again; it just updates what your instructor will read.

#### Handing in everything else

A Drive assignment takes a link. A link or file assignment takes whichever your instructor allowed — and where they allowed both, you get both forms: **Add a link** and **Add a file**, one above the other.

**Everything you attach is part of what you handed in.** A submission can hold several things at once — a write-up as a Google Doc link and a photograph of your whiteboard as a file, say — and your instructor sees all of them. A submission holds up to ten attachments. The list on your own page is in the order you attached them; your instructor reads it with the most recent at the top, each card saying when it arrived, so work you resubmit is the work they open first.

Adding something never replaces anything. What is already attached is listed above the forms, each with a **Remove** button, and removing is how you take something off: if you pasted the wrong link, add the right one and remove the wrong one. Your place in your instructor's queue is kept either way — correcting your work does not put you at the back.

While your instructor is reading your work, the list is fixed: the forms and the Remove buttons go away and the panel says why. This is not an error, and when their feedback arrives you can attach revised work and ask for another look.

#### Working as a team

Some assignments are handed in by a team, and the panel says so at the top: your team's name and who else is on it. There is **one piece of work between you and one grade shared by all of you**, so the panel shows who handed in what is standing — and **anybody on the team can add to it or take something off it**, which is worth agreeing on before two of you do. A code assignment gives the team one repository, named after the team, that every member can push to.

The grade and the feedback arrive on everybody's own page at the same moment, and reading it is still your own: marking your feedback read does not mark it read for your teammates. If your instructor is part-way through reading your team's work, nobody can change what is attached until they are done — the panel says so rather than letting somebody try.

#### Asking a question

The panel's **Comments** tab is a conversation with your instructors about this one assignment, and you can write there before you have handed anything in. Your question goes to the top of your instructor's list of things waiting on them, and their reply appears in the same tab. You can edit your own comment at any time with the pencil beside it, which marks it **Edited** for both sides; your instructor is not notified of an edit.

#### Marking a task done

**A task has nothing to hand in.** Some assignments are things to do, such as setting up your laptop. You mark a task done yourself, unless it is one that only your instructor can confirm, and the panel says which. If your instructor marks a task not done, it comes back to you to redo.

#### What the status means

There are five words an assignment can carry, and between them they say whose move it is:

| Status          | What it means                                                                  |
| --------------- | ------------------------------------------------------------------------------ |
| **Not started** | Nothing has been handed in. If it is a code or Drive assignment, Accept first. |
| **Accepted**    | You have your repository or your copy. Nothing has been handed in yet.         |
| **Submitted**   | Your work is with your instructor.                                             |
| **Resubmitted** | You have asked for another look at revised work.                               |
| **Graded**      | Your feedback is ready to read.                                                |

**Submitted covers four different things happening on your instructor's side, on purpose.** None of them is something you can act on, and being told that a grading run failed would invite a question you cannot answer. If something has gone wrong there, your instructor sees it and it is theirs to fix.

**Graded is blue rather than green.** Green is reserved for one thing — meeting the completion threshold — so the score beside the status is what tells you whether you passed, in green or red, with an icon as well as a color.

### Your feedback

When your instructor approves your grade, the feedback appears immediately — there is no separate release step — and, for a code assignment, is also posted as a comment on your pull request, which GitHub emails you about.

The **Feedback** tab shows every round, oldest first, each with its score and its report broken down by section. A resubmission is graded fresh rather than as an edit, so you keep both and can read what changed.

**Mark as read** clears the row from **Feedback to read**. It does nothing else — it does not tell your instructor anything you need to worry about, it does not gate resubmitting, and nothing waits on it.

**It does not clear work that came back incomplete.** That stays under **Needs another attempt** until you hand it in again, because reading why something fell short is not the same as having fixed it.

### Your goals

**Goals** sits beside Attendance in your sidebar, and what is on it is yours.

#### Topics for your next session

**Before your next coaching session** is the first thing on it: a list of what you want to raise with your coach. Add a topic the moment it comes up during the week — a question, a decision, something you want help with — and your coach reads the list before you meet. Remove a topic once you have talked about it; nothing removes it for you.

#### Setting a goal

Beneath that are your goals. Set a goal for something you want to get better at, **in your own words** — specific enough that you would know when you had reached it, which is the point of writing it yourself. A goal holds:

- **The competency it is about**, if any. If it is about one of the competencies your fellowship uses, choose the skill to work toward or the pitfall to work away from; if it is not, leave that off.
- **What success would look like.**
- **The skills, habits and mindsets** that would get you there.
- **What you will do before the next coaching session.**
- **Where you are with it** — Foundational, Developing, Proficient, Exceeds — or leave that until you have decided.

**Change any of it whenever you like**, and remove a goal when it stops being what you are working on. You do not need permission and you do not need to wait for a session, though most goals get agreed in one.

#### Updates under a goal

**Under each goal, write updates as you go.** An update is how it is going: a few lines in markdown, a link written as `[what it is](https://…)`, and files as evidence — a screenshot, a document — up to ten per update at the same size and kinds as any upload here. Edit or remove an update whenever you like. Your instructors can read your updates and open the files; nobody else can.

#### What your instructors see, and their comments

**Your instructors can see your goals**, which is the point of keeping them here rather than in a notebook: they read them before a coaching session and talk them through with you. They cannot edit them.

**What they can do is write to you under one.** Open a goal and there is a conversation beneath it: a coach may ask "Can you add a timeframe?", and you answer there, or by changing the goal, or both. A comment you have not opened yet shows as **new** on the goal and as a count on the Goals row in your sidebar; opening the goal clears it. You can edit your own comment at any time, which marks it **Edited**, or withdraw it, which leaves "Withdrawn." in its place.

#### Your coaching history

Beneath your goals is your **coaching history**: one dated snapshot per session of where things stood that day — your attendance and each course's figures at the moment the conversation ended — and, beneath the figures, anything your coach chose to share with you from the session: the question as it was asked and what they wrote. It is a record of that conversation, not a live scoreboard; your current standing is on your dashboard and your course pages.

### Asking for another look

For a **code** assignment, push your improved work to the same pull request. The panel then says you have pushed changes since your feedback, with an **Ask for another review** button. **Pushing is not asking** — the button is what tells your instructor you are ready, and until you press it they see a student still working. If your pull request was closed and you reopen it, that counts as asking.

Before you have pushed anything, the panel on work that came back incomplete says so and tells you that pushing is the next step. The button appears once there is a commit to review.

For every other kind, attach your revised work. Adding or removing anything asks your instructor to look at the new set — what they review is everything on the list, not only the thing you added last. Once you have been graded, a file you remove is kept behind the scenes even though it leaves your list, so you can still read the feedback against the work it describes.

### If you leave a program, or it finishes

**Neither takes your work back.** A program you have been removed from, and a course that has been archived, both stay in your sidebar, labelled, and everything you handed in and every piece of feedback you were given stays readable. What you cannot do is hand anything new in.

---

## What it does not do

Said plainly, because an hour spent looking for one of these is an hour wasted.

**Notifications are Slack DMs about two events and two summaries, off until somebody turns them on, and nothing more.** Feedback released, comments written, the grading pile, and work due or overdue — see [Slack notifications](#slack-notifications). No email, no push, no in-app inbox. A task marked done or sent back produces no DM, and neither does anything about attendance. Inside the application, the **Feedback to read** list on a fellow's dashboard remains the record — which is why that list exists and why nothing on it can be dismissed, whatever Slack did or did not deliver.

**The application sends no email at all.** Every link — the join link, the instructor link, an instructor invitation — is one somebody copies and sends themselves. This is deliberate: the application holds no email credentials. The only email that ever reaches a fellow is GitHub's own, about the comment posted on their pull request.

Also absent today:

- **A program's calendar is a range with the exceptions removed, and the exceptions are yours to remove.** Saying the program meets weekdays from September to June is two fields and a row of checkboxes; taking out Thanksgiving, winter break and a snow day is a handful of acts across the year. A break nobody removes is a week of mornings that open themselves and mark everybody absent. That is recoverable — the days are still removable afterwards, and removing them takes the absences with them — but it is work somebody has to notice, and the term grid is where they notice it.
- **A program with no schedule is still supported, and still behaves as it always did.** Nothing forces a program onto a calendar. Leave the settings empty and a session exists because somebody pressed Start, with the same consequence as before: a morning nobody opened is indistinguishable from a morning the program did not meet.
- **The code does not stop a fellow texting it to somebody at home.** Nothing does; that is collusion rather than authentication, and every technical answer is worse than the problem. A code that changed every thirty seconds did not stop it either — it only narrowed the window, at the cost of holding the shared screen hostage for the first five minutes of every class. What the application does instead is keep the record answerable: every check-in stores the minute it happened, so a fellow marked in at 10:25 for a class that started at 9:00 reads as exactly that, and you can ask. If a code has got out, replace it.
- **There is no weekly attendance percentage.** The week is shown as days, and the figure beside it is for the term. A weekly rate would divide by "mornings somebody remembered to start a session", so a forgotten Tuesday would read as a perfect week — a number that confident should not be one nobody can check.
- **A program is created empty, and carrying a year forward is course by course.** There is no "copy this whole program". Setting up next year is a new program and then one copy per course, which is four actions rather than one.
- **A program's name and its term cannot be changed after it is created.** Together they are what tells this year from every other one, everywhere in the application and in the name of every file exported from it. A program made by mistake is created again, which is cheap because it is created empty.
- **No way to join a single course of a program.** Being on the roster makes you a student of all of them; a course that has not started yet is simply unpublished. A fellow who has to repeat, repeats the whole program.
- **A cohort divides the roster and nothing else.** It grants no permission and decides nothing about who may grade, and there is no way to hand one assignment to only part of the roster.

- **No running average or grade summary for a fellow.** Scores are per assignment. Instructors read down a fellow's record; fellows read their own progress bar.
- **No notes of a fellow's own.** An instructor can keep staff-only notes on a fellow's record, and a fellow has nowhere to keep notes on their work.
- **No settings beyond your display name, your calendar feed, and your Slack notifications.**
- **No way to withdraw yourself from a program.** Ask your instructor.
- **No summary of one fellow's grades across a whole program.** Their record names every course and where they stand in each; the marks themselves are per course.
- **Nothing grades itself when a fellow pushes.** An instructor presses the button; one press covers a screen's worth.
- **Nothing reaches Salesforce yet.** This application serves its records in a form Salesforce can be filled from, and the setup that reads them on the Salesforce side is not finished, so grades are still re-entered by hand there.

What is planned, and in what order, is in [ROADMAP.md](ROADMAP.md).
