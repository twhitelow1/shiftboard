// Who counts as a manager on duty (M.O.D.): one definition for the manager-on-duty card (core/training.js)
// and the printed schedule's M.O.D. block (core/schedule-pdf.js).
//
// A shift makes its person a manager on duty only when it's in a manager position (the M.O.D. slot: a job code
// whose suggested role is Manager, like Manager or Chef). A manager, admin or Super Admin working any other
// position, or not scheduled at all, isn't on duty as a manager.

/** A manager position: a job code whose suggested role is Manager. */
export const isManagerJob = (job) => job?.defaultRole === 'manager';

/** Does this shift (worked by `user` as `job`) put them on duty as a manager? */
export const isModShift = (user, job) => !!user && isManagerJob(job);
