"""Generate the worksheet PDFs the extraction eval is scored against.

    python3 scripts/make-worksheets.py

Writes tests/worksheets/<name>.pdf. The labels in <name>.expected.json are
maintained by hand beside them.

These are generated rather than real, which is a weakness worth naming: the
same person wrote the sheet and the answer key. What stops that making the test
meaningless is WHERE the difficulty sits. The job is not reading text off a
page, it is deciding what counts as a question, and each sheet deliberately
surrounds its questions with things that read exactly like questions and are
not: an instruction line, a worked example with its answer already given, a
section heading, a teacher's name, a marks column, and a question broken across
a page boundary. A model that cannot tell those apart fails the eval no matter
who wrote the labels. Replace these with real worksheets when the school sends
some; the eval reads whatever pairs it finds.
"""
import os

from fpdf import FPDF

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(os.path.dirname(HERE), "tests", "worksheets")


class Sheet(FPDF):
    def header(self):
        # A running header on every page: real worksheets have one, and it must
        # not come back as a question, especially not twice.
        self.set_font("Helvetica", "I", 8)
        self.set_text_color(120)
        self.cell(0, 6, "Middletown High School", align="L")
        self.cell(0, 6, f"Page {self.page_no()}", align="R", new_x="LMARGIN", new_y="NEXT")
        self.set_text_color(0)
        self.ln(2)

    def title_block(self, title, teacher, due):
        self.set_font("Helvetica", "B", 15)
        self.multi_cell(0, 8, title, new_x="LMARGIN", new_y="NEXT")
        self.set_font("Helvetica", "", 10)
        self.multi_cell(0, 5.5, f"Teacher: {teacher}    Due: {due}", new_x="LMARGIN", new_y="NEXT")
        self.ln(3)

    def instructions(self, lines):
        self.set_font("Helvetica", "B", 10)
        self.multi_cell(0, 5.5, "Instructions", new_x="LMARGIN", new_y="NEXT")
        self.set_font("Helvetica", "", 10)
        for line in lines:
            self.multi_cell(0, 5.5, f"  {line}", new_x="LMARGIN", new_y="NEXT")
        self.ln(3)

    def section(self, label):
        self.set_font("Helvetica", "B", 12)
        self.multi_cell(0, 7, label, new_x="LMARGIN", new_y="NEXT")
        self.ln(1)

    def worked(self, prompt, answer):
        self.set_font("Helvetica", "BI", 10)
        self.multi_cell(0, 5.5, "Worked example (do not hand this one in)", new_x="LMARGIN", new_y="NEXT")
        self.set_font("Helvetica", "", 10)
        self.multi_cell(0, 5.5, prompt, new_x="LMARGIN", new_y="NEXT")
        self.set_font("Helvetica", "I", 10)
        self.multi_cell(0, 5.5, f"Answer: {answer}", new_x="LMARGIN", new_y="NEXT")
        self.ln(3)

    def question(self, number, text, marks=None, gap=10):
        self.set_font("Helvetica", "B", 10.5)
        self.cell(12, 6, number)
        self.set_font("Helvetica", "", 10.5)
        x = self.get_x()
        self.multi_cell(0, 6, text, new_x="LMARGIN", new_y="NEXT")
        if marks:
            self.set_font("Helvetica", "I", 9)
            self.set_x(x)
            self.multi_cell(0, 5, f"[{marks} marks]", align="R", new_x="LMARGIN", new_y="NEXT")
        self.ln(gap)


def math_sheet():
    pdf = Sheet()
    pdf.set_auto_page_break(auto=True, margin=18)
    pdf.add_page()
    pdf.title_block("Mathematics: Quadratics and Trigonometry", "Ms. Okafor", "Friday, week 4")
    pdf.instructions([
        "Answer all questions in the space provided.",
        "Show your working. An unsupported answer earns no marks.",
        "You may use a calculator for Section B only.",
    ])
    pdf.worked("Solve x2 - 5x + 6 = 0 by factorising.", "(x - 2)(x - 3) = 0, so x = 2 or x = 3.")

    pdf.section("Section A: Algebra")
    pdf.question("1 (a)", "Factorise x2 + 7x + 12.", 2)
    pdf.question("1 (b)", "Hence solve x2 + 7x + 12 = 0.", 2)
    pdf.question("2", "Use the quadratic formula to solve 2x2 - 3x - 5 = 0, giving your answers to two decimal places.", 4)
    pdf.question("3", "The discriminant of a quadratic is -9. Explain what this tells you about its roots.", 3)
    # Pushes question 4 onto page two, so the eval covers a page boundary.
    pdf.question("4", "A ball is thrown so that its height in metres after t seconds is h = 20t - 5t2. Find the time at which it returns to the ground.", 5, gap=40)

    pdf.section("Section B: Trigonometry")
    pdf.question("5 (a)", "State the exact value of sin 30 degrees.", 1)
    pdf.question("5 (b)", "A right-angled triangle has a hypotenuse of 13 cm and one side of 5 cm. Find the remaining side.", 3)
    pdf.question("6", "Prove that sin2 A + cos2 A = 1 for any angle A.", 4)
    pdf.set_font("Helvetica", "B", 10.5)
    pdf.multi_cell(0, 6, "Extension (no marks, attempt if you finish early)", new_x="LMARGIN", new_y="NEXT")
    pdf.set_font("Helvetica", "", 10.5)
    pdf.multi_cell(0, 6, "Find all values of A between 0 and 360 degrees for which tan A = 1.", new_x="LMARGIN", new_y="NEXT")
    pdf.output(os.path.join(OUT, "math-quadratics.pdf"))


def biology_sheet():
    pdf = Sheet()
    pdf.set_auto_page_break(auto=True, margin=18)
    pdf.add_page()
    pdf.title_block("Biology: Cell Transport", "Mr. Delgado", "Monday, week 6")
    pdf.instructions([
        "Work alone. This sheet is assessed.",
        "Write in full sentences where a question asks you to explain.",
    ])

    pdf.section("Part 1: Definitions")
    pdf.question("1", "Define diffusion.", 2)
    pdf.question("2", "Define osmosis, and state how it differs from diffusion.", 3)
    pdf.question("3", "Name the process by which a cell moves a substance against its concentration gradient.", 1)

    pdf.section("Part 2: Application")
    pdf.question("4 (a)", "A potato cylinder is placed in distilled water and gains mass. Explain why.", 3)
    pdf.question("4 (b)", "Predict what would happen to an identical cylinder placed in a concentrated sugar solution.", 2)
    pdf.question("5", "Red blood cells burst when placed in distilled water, but plant cells do not. Explain the difference.", 4, gap=35)
    pdf.question("6", "Describe one way the small intestine is adapted for absorption, and explain how that adaptation helps.", 4)
    pdf.output(os.path.join(OUT, "biology-cell-transport.pdf"))


os.makedirs(OUT, exist_ok=True)
math_sheet()
biology_sheet()
for name in sorted(os.listdir(OUT)):
    if name.endswith(".pdf"):
        print(f"  {name}  {os.path.getsize(os.path.join(OUT, name)):,} bytes")
