// The Academy's eleven reads, one door for api/query.ts. lib/academyReads.ts is their contract.
export { readAcademyLearning } from './learning.js';
export { readAcademyCatalogue, type CatalogueQuery } from './catalogue.js';
export { readAcademyCourse } from './course.js';
export { readAcademyEnrolment } from './enrolment.js';
export { readAcademyInstruction } from './instruction.js';
export { readAcademyCourses, type CoursesQuery } from './courses.js';
export { readAcademyRuns, readAcademyRun, type RunsQuery } from './runs.js';
export { readAcademySignoff } from './signoff.js';
export { readAcademyRecords, type RecordsQuery } from './records.js';
export { readAcademyTranscript } from './transcript.js';
// The lesson form's read (the lesson's body and video, to its course's editors alone).
export { readAcademyLesson } from './lesson.js';
export { readOpeningRemedies } from './remedy.js';
export { decodeCursor, type AcademyViewer, type CursorPart } from './common.js';
