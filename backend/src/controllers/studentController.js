const mongoose = require('mongoose');
const Student = require('../models/Student');
const Teacher = require('../models/Teacher');
const Session = require('../models/Session');
const { checkLocation, isValidCoordinatePair } = require('../utils/locationCheck');

/**
 * Mark Attendance using 4-digit code + GPS Verification (Configurable radius)
 * POST /api/student/mark-attendance
 */
exports.markAttendance = async (req, res) => {
  try {
    const { code, lat, lng, accuracy, gpsUnavailable, gpsError } = req.body;
    const studentId = req.body.studentId || req.user?.id;

    if (!studentId || !mongoose.Types.ObjectId.isValid(studentId)) {
      return res.status(400).json({
        success: false,
        message: 'Valid Student ID is required.'
      });
    }

    if (!code) {
      return res.status(400).json({
        success: false,
        message: 'Please enter the 4-digit session code.'
      });
    }

    const numLat = parseFloat(lat);
    const numLng = parseFloat(lng);
    const studentAccuracy = Math.max(0, parseFloat(accuracy) || 0);
    if (!gpsUnavailable && (isNaN(numLat) || isNaN(numLng))) {
      return res.status(400).json({
        success: false,
        message: 'Valid GPS location (lat, lng) is required for location verification.'
      });
    }

    const student = await Student.findById(studentId);
    if (!student) {
      return res.status(404).json({
        success: false,
        message: 'Student not found.'
      });
    }

    const cleanCode = code.toString().trim();
    const now = new Date();

    // Find active sessions matching code. If multiple teachers are running sessions,
    // match the session for this student's class and section.
    let sessions = await Session.find({
      code: cleanCode,
      status: 'active'
    });

    if (!sessions || sessions.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Invalid session code or session has expired.'
      });
    }

    // Filter out expired sessions
    sessions = sessions.filter((s) => new Date(s.expiresAt) > now);
    if (sessions.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'This attendance session has expired.'
      });
    }

    // Match session by student's class and section
    let targetSession = sessions.find(
      (s) =>
        s.class.trim().toLowerCase() === student.class.trim().toLowerCase() &&
        s.section.trim().toLowerCase() === student.section.trim().toLowerCase()
    );

    // If only 1 session exists with this code, use it to check class mismatch message
    if (!targetSession) {
      targetSession = sessions[0];
      if (
        targetSession.class.trim().toLowerCase() !== student.class.trim().toLowerCase() ||
        targetSession.section.trim().toLowerCase() !== student.section.trim().toLowerCase()
      ) {
        return res.status(403).json({
          success: false,
          message: `This session is for Class ${targetSession.class}-${targetSession.section}. You are enrolled in ${student.class}-${student.section}.`
        });
      }
    }

    // Check if student has already marked attendance for this session
    const alreadyMarked = targetSession.students.some(
      (entry) => entry.studentId.toString() === student._id.toString()
    );

    if (alreadyMarked) {
      return res.status(400).json({
        success: false,
        message: 'You have already marked attendance for this session.'
      });
    }

    // Perform GPS Location Verification with Session's Configured Radius (default 30m)
    const allowedRadius = targetSession.radius !== undefined ? targetSession.radius : 30;
    if (allowedRadius > 0 && (gpsUnavailable || !isValidCoordinatePair(numLat, numLng))) {
      return res.status(400).json({
        success: false,
        message: gpsError || `This session requires GPS within ${allowedRadius}m. Please enable High-Accuracy Location or step near a window.`
      });
    }

    const studentLocation = {
      lat: allowedRadius > 0 ? numLat : 0,
      lng: allowedRadius > 0 ? numLng : 0,
      accuracy: allowedRadius > 0 ? studentAccuracy : 0
    };
    const { isWithinRange, distance, effectiveRadiusMeters, accuracyBuffer } = checkLocation(
      targetSession.teacherLocation,
      studentLocation,
      allowedRadius
    );

    if (!isWithinRange) {
      const toleranceNote = accuracyBuffer > 0 ? ` (${allowedRadius}m + ${accuracyBuffer}m GPS tolerance)` : '';
      const accuracyHint = studentAccuracy > 200
        ? ` Note: Low device GPS accuracy (±${studentAccuracy}m) detected — enable Precise Location or step near a window.`
        : '';
      return res.status(403).json({
        success: false,
        message: `GPS Verification Failed: You are ${distance}m away. Must be within ${effectiveRadiusMeters}m${toleranceNote} of the classroom.${accuracyHint}`,
        distance,
        allowedRadius,
        effectiveRadiusMeters
      });
    }

    // Atomically record attendance in Session to prevent race conditions during high concurrent traffic
    const updatedSession = await Session.findOneAndUpdate(
      {
        _id: targetSession._id,
        status: 'active',
        'students.studentId': { $ne: student._id }
      },
      {
        $push: {
          students: {
            studentId: student._id,
            markedAt: now,
            status: 'present'
          }
        }
      },
      { new: true }
    );

    if (!updatedSession) {
      return res.status(400).json({
        success: false,
        message: 'You have already marked attendance for this session.'
      });
    }

    // Record attendance in Student profile
    await Student.findByIdAndUpdate(studentId, {
      $push: {
        attendance: {
          sessionId: targetSession._id,
          subject: targetSession.subject,
          date: now,
          status: 'present'
        }
      }
    });

    return res.status(200).json({
      success: true,
      message: 'Attendance marked successfully!',
      data: {
        subject: targetSession.subject,
        class: targetSession.class,
        section: targetSession.section,
        markedAt: now,
        distanceMeters: distance,
        status: 'present'
      }
    });
  } catch (error) {
    console.error('Error in markAttendance:', error);
    return res.status(500).json({
      success: false,
      message: error.message || 'Server error while marking attendance.'
    });
  }
};

/**
 * Helper to determine color and status tag based on attendance percentage
 */
const getStatusMeta = (percentage) => {
  if (percentage >= 75) {
    return {
      color: '#22c55e', // Green
      tailwindColor: 'text-green-600 bg-green-500 border-green-500',
      badgeBg: 'bg-green-100 text-green-800 border-green-300',
      status: 'Regular',
      label: 'Regular'
    };
  } else if (percentage >= 50) {
    return {
      color: '#eab308', // Yellow
      tailwindColor: 'text-yellow-600 bg-yellow-500 border-yellow-500',
      badgeBg: 'bg-yellow-100 text-yellow-800 border-yellow-300',
      status: 'Needs Improvement',
      label: 'Needs Improvement'
    };
  } else {
    return {
      color: '#ef4444', // Red
      tailwindColor: 'text-red-600 bg-red-500 border-red-500',
      badgeBg: 'bg-red-100 text-red-800 border-red-300',
      status: 'Irregular',
      label: 'Irregular'
    };
  }
};

/**
 * Get attendance strip & subject-wise stats for a student
 * GET /api/student/strip/:id
 */
exports.getAttendanceStrip = async (req, res) => {
  try {
    const { id } = req.params;
    if (!id || !mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid Student ID.'
      });
    }

    const student = await Student.findById(id);

    if (!student) {
      return res.status(404).json({
        success: false,
        message: 'Student not found.'
      });
    }

    // Find all sessions that have occurred for this student's class and section (case-insensitive)
    const totalSessions = await Session.find({
      class: new RegExp(`^${student.class.trim()}$`, 'i'),
      section: new RegExp(`^${student.section.trim()}$`, 'i')
    });

    const totalSessionsCount = totalSessions.length;
    const presentCount = student.attendance.filter((a) => a.status === 'present').length;
    const absentCount = Math.max(0, totalSessionsCount - presentCount);

    const overallPercentage = totalSessionsCount > 0
      ? Math.round((presentCount / totalSessionsCount) * 100)
      : (presentCount > 0 ? 100 : 0);

    const overallMeta = getStatusMeta(overallPercentage);

    // Subject-wise calculation
    const subjectStatsMap = new Map();

    // Default multi-subject portfolio if student has subjects or for curriculum
    const defaultCurriculum = [
      'Data Structures & Algorithms',
      'Operating Systems',
      'Database Management Systems',
      'Computer Networks',
      'Software Engineering'
    ];

    const studentEnrolledSubjects = student.subjects && student.subjects.length > 0 
      ? student.subjects 
      : defaultCurriculum;

    studentEnrolledSubjects.forEach((subj) => {
      subjectStatsMap.set(subj, { total: 0, present: 0 });
    });

    // Group total sessions by subject
    totalSessions.forEach((sess) => {
      const subj = sess.subject;
      if (!subjectStatsMap.has(subj)) {
        subjectStatsMap.set(subj, { total: 0, present: 0 });
      }
      subjectStatsMap.get(subj).total += 1;
    });

    // Group student's present attendance by subject
    student.attendance.forEach((att) => {
      if (att.status === 'present') {
        const subj = att.subject;
        if (!subjectStatsMap.has(subj)) {
          subjectStatsMap.set(subj, { total: 1, present: 0 });
        }
        subjectStatsMap.get(subj).present += 1;
      }
    });

    const subjectStrips = [];
    subjectStatsMap.forEach((val, subject) => {
      const pct = val.total > 0 ? Math.round((val.present / val.total) * 100) : (val.present > 0 ? 100 : 0);
      const meta = getStatusMeta(pct);
      subjectStrips.push({
        subject,
        totalClasses: val.total,
        presentClasses: val.present,
        absentClasses: Math.max(0, val.total - val.present),
        percentage: pct,
        color: meta.color,
        status: val.total === 0 ? 'Upcoming' : meta.status,
        badgeBg: val.total === 0 ? 'bg-sky-100 text-sky-800 border-sky-200' : meta.badgeBg
      });
    });

    return res.status(200).json({
      success: true,
      student: {
        id: student._id,
        name: student.name,
        rollNumber: student.rollNumber,
        class: student.class,
        section: student.section,
        subjects: studentEnrolledSubjects
      },
      overall: {
        totalSessions: totalSessionsCount || student.attendance.length,
        presentSessions: presentCount,
        absentSessions: absentCount,
        percentage: overallPercentage,
        color: overallMeta.color,
        status: overallMeta.status,
        badgeBg: overallMeta.badgeBg
      },
      subjectStrips
    });
  } catch (error) {
    console.error('Error in getAttendanceStrip:', error);
    return res.status(500).json({
      success: false,
      message: error.message || 'Server error while calculating attendance strip.'
    });
  }
};

/**
 * Get full attendance history for a student
 * GET /api/student/history/:id
 */
exports.getAttendanceHistory = async (req, res) => {
  try {
    const { id } = req.params;
    if (!id || !mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid Student ID.'
      });
    }

    const student = await Student.findById(id).populate('attendance.sessionId', 'code createdAt teacherId');

    if (!student) {
      return res.status(404).json({
        success: false,
        message: 'Student not found.'
      });
    }

    const history = student.attendance
      .map((entry) => ({
        id: entry._id,
        sessionId: entry.sessionId?._id || entry.sessionId,
        subject: entry.subject,
        date: entry.date,
        status: entry.status,
        code: entry.sessionId?.code || 'N/A'
      }))
      .sort((a, b) => new Date(b.date) - new Date(a.date));

    return res.status(200).json({
      success: true,
      count: history.length,
      history
    });
  } catch (error) {
    console.error('Error in getAttendanceHistory:', error);
    return res.status(500).json({
      success: false,
      message: error.message || 'Server error while fetching attendance history.'
    });
  }
};

/**
 * Get aggregated Timetable for a Student (compiled from all teachers teaching this student's class & section)
 * GET /api/student/timetable/:id
 */
exports.getStudentTimetable = async (req, res) => {
  try {
    const studentId = req.params.id || req.user?.id;
    if (!studentId || !mongoose.Types.ObjectId.isValid(studentId)) {
      return res.status(400).json({
        success: false,
        message: 'Valid Student ID is required.'
      });
    }

    const student = await Student.findById(studentId);
    if (!student) {
      return res.status(404).json({
        success: false,
        message: 'Student not found.'
      });
    }

    const cleanClass = (student.class || '').trim();
    const cleanSection = (student.section || '').trim();

    let classRegex;
    const raw = cleanClass.toUpperCase();
    if (/^(CS|CSE|COMPUTER)/.test(raw)) {
      classRegex = /^(CS|CSE|COMPUTER)/i;
    } else if (/^(CIVIL|CE)/.test(raw)) {
      classRegex = /^(CIVIL|CE)/i;
    } else if (/^(MECH|MECHANICAL|ME)/.test(raw)) {
      classRegex = /^(MECH|MECHANICAL|ME)/i;
    } else if (/^(ELECTRICAL|EE|EEE)/.test(raw)) {
      classRegex = /^(ELECTRICAL|EE|EEE)/i;
    } else if (/^(ELECTRONICS|ECE)/.test(raw)) {
      classRegex = /^(ELECTRONICS|ECE)/i;
    } else {
      const cleanPrefix = raw.replace(/[-_\s]*\d+.*$/, '').trim();
      classRegex = cleanPrefix.length >= 2 ? new RegExp(`^(${raw}|${cleanPrefix})`, 'i') : new RegExp(`^${raw}`, 'i');
    }

    const teachers = await Teacher.find({
      'timetable.class': { $regex: classRegex }
    }).select('name email timetable');

    const combinedTimetable = [];
    teachers.forEach((t) => {
      (t.timetable || []).forEach((slot) => {
        const slotClass = (slot.class || '').trim();
        const slotSec = (slot.section || '').trim();

        if (classRegex.test(slotClass)) {
          if (!slotSec || !cleanSection || slotSec.toLowerCase() === cleanSection.toLowerCase()) {
            const slotObj = slot.toObject ? slot.toObject() : { ...slot };
            combinedTimetable.push({
              ...slotObj,
              teacherName: t.name,
              teacherEmail: t.email
            });
          }
        }
      });
    });

    return res.status(200).json({
      success: true,
      count: combinedTimetable.length,
      timetable: combinedTimetable
    });
  } catch (error) {
    console.error('Error in getStudentTimetable:', error);
    return res.status(500).json({
      success: false,
      message: error.message || 'Server error while fetching student timetable.'
    });
  }
};
