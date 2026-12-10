-- A section is tagged with several skills, and a skill holds sub-skills.
--
-- A section was tagged with one skill. The Implementation skills are layers of the stack, so one
-- figure for Python Programming adds together every topic inside the layer and cannot say which
-- topic a fellow is weak in. A skill row may now name a parent skill, which makes it a sub-skill,
-- and a section names a list of skills and sub-skills. A section's score counts toward each skill
-- it names and toward the parent of each sub-skill it names.
--
-- `grading_draft_sections.skill_id` becomes the list `skill_ids`, and `skillId` inside
-- `assignments.scored_sections` becomes the list `skillIds`. No released version of the
-- application reads either: both arrived on the branch this migration belongs to. The list has no
-- foreign key, as the declaration's list has none, and `skills.removeSkill` refuses to delete a
-- skill that a round section names.

-- AlterTable
ALTER TABLE "skills" ADD COLUMN "parent_skill_id" UUID;

-- CreateIndex
CREATE INDEX "skills_parent_skill_id_idx" ON "skills"("parent_skill_id");

-- AddForeignKey
ALTER TABLE "skills" ADD CONSTRAINT "skills_parent_skill_id_fkey" FOREIGN KEY ("parent_skill_id") REFERENCES "skills"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AlterTable
ALTER TABLE "grading_draft_sections" ADD COLUMN "skill_ids" UUID[] DEFAULT ARRAY[]::UUID[];

-- Each round section's one skill becomes a list of one, before the column is dropped.
UPDATE "grading_draft_sections" SET "skill_ids" = ARRAY["skill_id"] WHERE "skill_id" IS NOT NULL;

-- DropForeignKey
ALTER TABLE "grading_draft_sections" DROP CONSTRAINT "grading_draft_sections_skill_id_fkey";

-- DropIndex
DROP INDEX "grading_draft_sections_skill_id_idx";

-- AlterTable
ALTER TABLE "grading_draft_sections" DROP COLUMN "skill_id";

-- CreateIndex
CREATE INDEX "grading_draft_sections_skill_ids_idx" ON "grading_draft_sections" USING GIN ("skill_ids");

-- Hand-written from here down.

-- Each declared section's `skillId` becomes `skillIds`, a list of one. Only assignments holding a
-- section with a `skillId` are rewritten, and the sections keep their order.
UPDATE "assignments" AS assignment
SET "scored_sections" = (
  SELECT jsonb_agg(
    CASE
      WHEN jsonb_typeof(declared.entry) = 'object' AND declared.entry ? 'skillId' THEN
        (declared.entry - 'skillId')
        || CASE
             WHEN COALESCE(declared.entry ->> 'skillId', '') = '' THEN '{}'::jsonb
             ELSE jsonb_build_object('skillIds', jsonb_build_array(declared.entry -> 'skillId'))
           END
      ELSE declared.entry
    END
    ORDER BY declared.position
  )
  FROM jsonb_array_elements(assignment."scored_sections") WITH ORDINALITY AS declared(entry, position)
)
WHERE jsonb_typeof(assignment."scored_sections") = 'array'
  AND EXISTS (
    SELECT 1
    -- Read as an empty list when the column is not a list, because Postgres may evaluate this
    -- condition before the one above it.
    FROM jsonb_array_elements(
      CASE WHEN jsonb_typeof(assignment."scored_sections") = 'array' THEN assignment."scored_sections" ELSE '[]'::jsonb END
    ) AS declared(entry)
    WHERE jsonb_typeof(declared.entry) = 'object' AND declared.entry ? 'skillId'
  );

-- The sub-skills of the Software Engineering taxonomy's Implementation group, from the
-- "Sub-skills in the Implementation group" table of `skills-taxonomy.md` in the curriculum
-- repository, in the order the lessons teach them. Each row finds its parent by canonical id, so a
-- database whose taxonomy no longer holds that parent receives no row for it. The canonical id of
-- a sub-skill is its name in kebab case.
INSERT INTO "skills" ("id", "taxonomy_id", "group_id", "parent_skill_id", "canonical_id", "name", "definition", "position")
SELECT gen_random_uuid(), parent."taxonomy_id", parent."group_id", parent."id", seed."canonical_id", seed."name", seed."definition", seed."position"
FROM (VALUES
  ('python-programming', 1, 'assigning-and-updating-variables', 'Assigning and updating variables', 'Assign a value to a variable with a `snake_case` name that says what it holds, and update it with reassignment or augmented assignment such as `+=`.'),
  ('python-programming', 2, 'writing-arithmetic-expressions', 'Writing arithmetic expressions', 'Compute a value with the arithmetic operators, including `//` for whole-number division and `%` for the remainder.'),
  ('python-programming', 3, 'combining-conditions', 'Combining conditions', 'Combine comparisons with `and`, `or` and `not`, adding parentheses where precedence would group them differently than intended.'),
  ('python-programming', 4, 'converting-between-types', 'Converting between types', 'Convert a value to the type an operation needs with `int()`, `float()` or `str()`, such as text that holds a number.'),
  ('python-programming', 5, 'formatting-output-with-f-strings', 'Formatting output with f-strings', 'Place values inside a string with an f-string, using format specifiers such as `:.2f` and column widths to control how they appear.'),
  ('python-programming', 6, 'writing-a-function', 'Writing a function', 'Define a function with parameters for the values it needs, and call it with arguments.'),
  ('python-programming', 7, 'returning-data-instead-of-printing-it', 'Returning data instead of printing it', 'Write a function that returns its result, so that a test can check the result and the caller can decide how to display it.'),
  ('python-programming', 8, 'giving-a-parameter-a-default-value', 'Giving a parameter a default value', 'Give a parameter a default value so that callers can leave it out, and call the function with positional or keyword arguments.'),
  ('python-programming', 9, 'calling-a-function-inside-another-function', 'Calling a function inside another function', 'Use the value one function returns as an argument or operand in another function, including a call nested inside a call.'),
  ('python-programming', 10, 'passing-values-in-instead-of-using-globals', 'Passing values in instead of using globals', 'Pass values into a function as arguments and return results out, instead of reading or assigning global variables.'),
  ('python-programming', 11, 'removing-repeated-code', 'Removing repeated code', 'Move code that appears in several places into one place, so that a change to it is made only once.'),
  ('python-programming', 12, 'writing-a-conditional-chain', 'Writing a conditional chain', 'Write an `if`/`elif`/`else` chain whose branches are ordered so that every branch can be reached.'),
  ('python-programming', 13, 'writing-a-guard-clause', 'Writing a guard clause', 'Return early when a condition rules out the rest of a function, so that the remaining code needs no `else`.'),
  ('python-programming', 14, 'testing-for-an-empty-or-missing-value', 'Testing for an empty or missing value', 'Use `if not value:` to catch an empty value and `if value is None:` to catch a missing one, choosing by whether an empty value is allowed.'),
  ('python-programming', 15, 'writing-a-conditional-expression', 'Writing a conditional expression', 'Choose between two values in one expression with `value_if_true if condition else value_if_false`.'),
  ('python-programming', 16, 'indexing-and-slicing-a-sequence', 'Indexing and slicing a sequence', 'Read an element of a string or list by index and a section by slice, including negative positions, and check that a position exists before reading it.'),
  ('python-programming', 17, 'using-string-methods', 'Using string methods', 'Search and change text with string methods such as `strip()`, `lower()`, `find()`, `replace()` and `split()`, chaining two in one expression where that helps.'),
  ('python-programming', 18, 'reading-user-input', 'Reading user input', 'Read a line with `input()`, clean it with `strip()` and `lower()`, and convert it to the type the program needs.'),
  ('python-programming', 19, 'handling-invalid-input-with-try-except', 'Handling invalid input with `try`/`except`', 'Put a conversion that can fail inside `try`, and use `except ValueError` to print a message instead of crashing.'),
  ('python-programming', 20, 'writing-a-for-loop-with-range', 'Writing a `for` loop with `range()`', 'Repeat code a known number of times with `for` and `range()`, choosing the start, stop and step.'),
  ('python-programming', 21, 'looping-over-an-iterable', 'Looping over an iterable', 'Loop over each character of a string or each element of a list with `for`, using `enumerate()` when the loop also needs each position.'),
  ('python-programming', 22, 'writing-a-while-loop', 'Writing a `while` loop', 'Repeat code until a condition changes, when the number of repetitions is not known in advance.'),
  ('python-programming', 23, 'repeating-until-input-is-valid', 'Repeating until input is valid', 'Ask for input inside a `while` loop until the answer is valid, using `break` to leave the loop and `continue` to ask again.'),
  ('python-programming', 24, 'writing-an-accumulator', 'Writing an accumulator', 'Set a starting value before a loop, combine each element into it inside the loop, and return it after the loop.'),
  ('python-programming', 25, 'changing-a-list-with-its-methods', 'Changing a list with its methods', 'Add, insert, replace and remove elements with `append()`, `insert()`, `pop()`, `remove()` and index assignment.'),
  ('python-programming', 26, 'reaching-into-nested-data', 'Reaching into nested data', 'Read a value from a list or dictionary held inside another, reaching through one level at a time.'),
  ('python-programming', 27, 'unpacking-a-sequence', 'Unpacking a sequence', 'Assign the elements of a list or tuple to several variables in one statement, including with `*rest`.'),
  ('python-programming', 28, 'copying-instead-of-changing-the-caller-s-data', 'Copying instead of changing the caller''s data', 'Copy a list or dictionary before changing it inside a function, so that the caller''s data stays the same.'),
  ('python-programming', 29, 'reading-a-dictionary-value', 'Reading a dictionary value', 'Read a value with brackets when the key must exist, and with `.get()` when it might not.'),
  ('python-programming', 30, 'adding-updating-and-removing-keys', 'Adding, updating and removing keys', 'Add, update and delete key-value pairs with assignment, `del` and `.pop()`, including with a key held in a variable.'),
  ('python-programming', 31, 'looping-over-a-dictionary', 'Looping over a dictionary', 'Loop over a dictionary''s keys, values or key-value pairs, using `.items()` and unpacking when the loop needs both.'),
  ('python-programming', 32, 'building-a-lookup-table', 'Building a lookup table', 'Build a dictionary in a loop, such as a count or a total for each key, starting each new key with `.get(key, 0)`.'),
  ('python-programming', 33, 'raising-an-error', 'Raising an error', 'Raise `ValueError` with a message that says why, when a function is handed a value it cannot work with.'),
  ('python-programming', 34, 'transforming-a-list-with-a-comprehension', 'Transforming a list with a comprehension', 'Build a new list that holds one value made from each element of another list.'),
  ('python-programming', 35, 'filtering-a-list-with-a-comprehension', 'Filtering a list with a comprehension', 'Build a new list that keeps only the elements that pass a test, transforming them as well where needed.'),
  ('python-programming', 36, 'reducing-a-list-with-a-built-in-function', 'Reducing a list with a built-in function', 'Combine a list into one value with `sum()`, `min()`, `max()` or `len()`.'),
  ('python-programming', 37, 'finding-the-first-match', 'Finding the first match', 'Return the first element that passes a test, using a loop with an early `return`, and decide what to return when nothing passes.'),
  ('python-programming', 38, 'sorting-a-list', 'Sorting a list', 'Sort with `sorted()` to get a new list, or with `.sort()` to change the list in place, choosing by whether the original order must survive.'),
  ('python-programming', 39, 'combining-steps', 'Combining steps', 'Do several jobs in sequence, such as transforming, sorting and slicing, and give each intermediate result a name.'),
  ('python-programming', 40, 'writing-a-decorator', 'Writing a decorator', 'Write a decorator that adds the same behavior to any function it is applied to.'),
  ('python-programming', 41, 'applying-a-decorator', 'Applying a decorator', 'Apply a decorator to each function or method that needs its behavior.'),
  ('object-oriented-programming', 1, 'writing-a-subclass', 'Writing a subclass', 'Write a class that inherits the attributes and methods of another class, and add what is different about it.'),
  ('object-oriented-programming', 2, 'reusing-the-parent-class-s-methods', 'Reusing the parent class''s methods', 'Call a method the parent class already has, instead of copying its code into the subclass.'),
  ('object-oriented-programming', 3, 'overriding-a-method', 'Overriding a method', 'Give a subclass its own version of a method, so that objects of that subclass respond differently when the method is called.'),
  ('object-oriented-programming', 4, 'creating-instances-of-a-subclass', 'Creating instances of a subclass', 'Create each object from the subclass it belongs to, with the values that subclass needs.'),
  ('object-oriented-programming', 5, 'writing-a-property', 'Writing a property', 'Store a value in a non-public attribute, and let other code read and assign it through a property.'),
  ('object-oriented-programming', 6, 'using-polymorphism', 'Using polymorphism', 'Call the same method on objects of different classes, and let each object respond in its own way, without checking which class it belongs to.'),
  ('object-oriented-programming', 7, 'refusing-a-value-that-breaks-a-rule', 'Refusing a value that breaks a rule', 'Raise `ValueError` when code tries to store a value that the class''s rule does not allow.'),
  ('object-oriented-programming', 8, 'refusing-an-action-that-breaks-a-rule', 'Refusing an action that breaks a rule', 'Raise `ValueError` when code asks an object to do something that the class''s rule does not allow, such as returning a loan twice.'),
  ('object-oriented-programming', 9, 'enforcing-a-rule-when-an-object-is-created', 'Enforcing a rule when an object is created', 'Check a rule as soon as an object is created, so that no object can start out with a value that breaks the rule.'),
  ('object-oriented-programming', 10, 'writing-an-error-message-that-says-why', 'Writing an error message that says why', 'Write a refusal''s message so that it tells the user what went wrong, naming the value or the object involved.'),
  ('object-oriented-programming', 11, 'leaving-the-data-unchanged-after-a-refusal', 'Leaving the data unchanged after a refusal', 'Check every rule before changing any data, so that after a refusal every value is what it was before.')
) AS seed("parent_canonical_id", "position", "canonical_id", "name", "definition")
JOIN "skill_taxonomies" AS taxonomy ON taxonomy."discipline" = 'SOFTWARE_ENGINEERING'
JOIN "skills" AS parent
  ON parent."taxonomy_id" = taxonomy."id"
  AND parent."canonical_id" = seed."parent_canonical_id"
  AND parent."parent_skill_id" IS NULL
ON CONFLICT ("taxonomy_id", "canonical_id") DO NOTHING;
