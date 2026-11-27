const mongoose = require('mongoose');
const {
  Document,
  Packer,
  Paragraph,
  Table,
  TableRow,
  TableCell,
  TextRun,
  WidthType,
  AlignmentType,
  BorderStyle,
  ShadingType
} = require('docx');
const Teacher = require('../models/Teacher');
const Student = require('../models/Student');
const Session = require('../models/Session');
const generateCode = require('../utils/generateCode');
const { isValidCoordinatePair } = require('../utils/locationCheck');

/**
 * Add or update teacher's timetable
 * POST /api/teacher/timetable
 */
exports.addTimetable = async (req, res) => {
  try {
    const { teacherId, timetable } = req.body;
    const targetTeacherId = teacherId || req.user?.id;

    if (!targetTeacherId || !mongoose.Types.ObjectId.isValid(targetTeacherId)) {
      return res.status(400).json({
        success: false,
        message: 'Valid Teacher ID is required.'
      });
    }

    if (!Array.isArray(timetable)) {
      return res.status(400).json({
        success: false,
        message: 'Timetable must be an array of schedule entries.'
      });
    }

    const teacher = await Teacher.findById(targetTeacherId);
    if (!teacher) {
      return res.status(404).json({
        success: false,
        message: 'Teacher not found.'
      });
    }

    teacher.timetable = timetable;
    await teacher.save();

    return res.status(200).json({
      success: true,
      message: 'Timetable updated successfully.',
      timetable: teacher.timetable
    });
  } catch (error) {
    console.error('Error in addTimetable:', error);
    return res.status(500).json({
      success: false,
      message: error.message || 'Server error while saving timetable.'
    });
  }
};

/**
 * Get teacher's timetable
 * GET /api/teacher/timetable/:id
 */
exports.getTimetable = async (req, res) => {
  try {
    const { id } = req.params;
    if (!id || !mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid Teacher ID.'
      });
    }

    const teacher = await Teacher.findById(id).select('name email subject timetable');

    if (!teacher) {
      return res.status(404).json({
        success: false,
        message: 'Teacher not found.'
      });
    }

    return res.status(200).json({
      success: true,
      teacher: {
        id: teacher._id,
        name: teacher.name,
        email: teacher.email,
        subject: teacher.subject
      },
      timetable: teacher.timetable
    });
  } catch (error) {
    console.error('Error in getTimetable:', error);
    return res.status(500).json({
      success: false,
      message: error.message || 'Server error while fetching timetable.'
    });
  }
};

/**
 * Start a new Attendance Session (Custom validity with 4-digit code & GPS coordinates)
 * POST /api/teacher/start-session
 */
exports.startSession = async (req, res) => {
  try {
    const { subject, class: targetClass, section, lat, lng, accuracy, durationMinutes, radius } = req.body;
    const teacherId = req.body.teacherId || req.user?.id;

    if (!teacherId || !mongoose.Types.ObjectId.isValid(teacherId) || !subject || !targetClass || !section) {
      return res.status(400).json({
        success: false,
        message: 'Please provide valid teacherId, subject, class, and section.'
      });
    }

    const validRadius = radius !== undefined ? Math.max(0, parseInt(radius, 10)) : 30;

    const parsedLat = parseFloat(lat);
    const parsedLng = parseFloat(lng);
    const numAccuracy = Math.max(0, parseFloat(accuracy) || 0);

    // If GPS is ON (radius > 0), coordinates must be valid non-zero geographic coordinates
    if (validRadius > 0 && !isValidCoordinatePair(parsedLat, parsedLng)) {
      return res.status(400).json({
        success: false,
        message: 'GPS is enabled but valid coordinates were not provided. Try again or set radius to No GPS.'
      });
    }

    const numLat = validRadius > 0 ? parsedLat : 0;
    const numLng = validRadius > 0 ? parsedLng : 0;

    // Auto-expire any existing active sessions by this teacher
    await Session.updateMany(
      { teacherId, status: 'active' },
      { $set: { status: 'expired' } }
    );

    // Duration in minutes (default 5 min if not specified or invalid)
    const validDuration = Math.max(1, Math.min(180, parseInt(durationMinutes, 10) || 5));

    // Generate unique 4-digit session code
    const code = generateCode();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + validDuration * 60 * 1000);

    const session = new Session({
      teacherId,
      subject: subject.trim(),
      class: targetClass.trim(),
      section: section.trim(),
      code,
      teacherLocation: {
        lat: numLat,
        lng: numLng,
        accuracy: validRadius > 0 ? numAccuracy : 0
      },
      durationMinutes: validDuration,
      radius: validRadius,
      createdAt: now,
      expiresAt,
      status: 'active',
      students: []
    });

    await session.save();

    return res.status(201).json({
      success: true,
      message: `Attendance session started! Code: ${session.code} (Active for ${validDuration} mins)`,
      session: {
        id: session._id,
        code: session.code,
        subject: session.subject,
        class: session.class,
        section: session.section,
        createdAt: session.createdAt,
        expiresAt: session.expiresAt,
        status: session.status,
        teacherLocation: session.teacherLocation,
        durationMinutes: validDuration,
        radius: validRadius,
        durationSeconds: validDuration * 60
      }
    });
  } catch (error) {
    console.error('Error in startSession:', error);
    return res.status(500).json({
      success: false,
      message: error.message || 'Server error while starting session.'
    });
  }
};

/**
 * Extend an active session by additional minutes
 * POST /api/teacher/extend-session
 */
exports.extendSession = async (req, res) => {
  try {
    const { sessionId, extraMinutes = 2 } = req.body;
    const teacherId = req.body.teacherId || req.user?.id;

    if (!sessionId || !mongoose.Types.ObjectId.isValid(sessionId)) {
      return res.status(400).json({
        success: false,
        message: 'Valid Session ID is required.'
      });
    }

    const session = await Session.findOne({ _id: sessionId, teacherId });
    if (!session) {
      return res.status(404).json({
        success: false,
        message: 'Active session not found.'
      });
    }

    const addMs = Math.max(1, parseInt(extraMinutes, 10) || 2) * 60 * 1000;
    const baseTime = session.status === 'active' && new Date(session.expiresAt) > new Date()
      ? new Date(session.expiresAt).getTime()
      : Date.now();

    session.expiresAt = new Date(baseTime + addMs);
    session.status = 'active';
    await session.save();

    return res.status(200).json({
      success: true,
      message: `Session extended by ${extraMinutes} minutes.`,
      expiresAt: session.expiresAt
    });
  } catch (error) {
    console.error('Error in extendSession:', error);
    return res.status(500).json({
      success: false,
      message: error.message || 'Server error while extending session.'
    });
  }
};

/**
 * Manually end/expire an active session immediately
 * POST /api/teacher/end-session
 */
exports.endSession = async (req, res) => {
  try {
    const { sessionId } = req.body;
    const teacherId = req.body.teacherId || req.user?.id;

    if (!sessionId || !mongoose.Types.ObjectId.isValid(sessionId)) {
      return res.status(400).json({
        success: false,
        message: 'Valid Session ID is required.'
      });
    }

    const session = await Session.findOneAndUpdate(
      { _id: sessionId, teacherId },
      { $set: { status: 'expired', expiresAt: new Date() } },
      { new: true }
    );

    if (!session) {
      return res.status(404).json({
        success: false,
        message: 'Session not found.'
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Session ended successfully.',
      session
    });
  } catch (error) {
    console.error('Error in endSession:', error);
    return res.status(500).json({
      success: false,
      message: error.message || 'Server error while ending session.'
    });
  }
};

/**
 * Permanently delete a session record from history
 * DELETE /api/teacher/session/:sessionId
 */
exports.deleteSession = async (req, res) => {
  try {
    const { sessionId } = req.params;
    const teacherId = req.user?.id || req.user?._id;

    if (!sessionId || !mongoose.Types.ObjectId.isValid(sessionId)) {
      return res.status(400).json({
        success: false,
        message: 'Valid Session ID is required.'
      });
    }

    if (!teacherId || !mongoose.Types.ObjectId.isValid(teacherId)) {
      return res.status(401).json({
        success: false,
        message: 'Unauthorized.'
      });
    }

    const session = await Session.findOneAndDelete({
      _id: new mongoose.Types.ObjectId(sessionId),
      $or: [
        { teacherId: teacherId },
        { teacherId: new mongoose.Types.ObjectId(teacherId) }
      ]
    });

    if (!session) {
      return res.status(404).json({
        success: false,
        message: 'Session not found or unauthorized.'
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Session deleted from history.'
    });
  } catch (error) {
    console.error('Error in deleteSession:', error);
    return res.status(500).json({
      success: false,
      message: error.message || 'Server error while deleting session.'
    });
  }
};

/**
 * Get all sessions started by a teacher
 * GET /api/teacher/sessions/:id
 */
exports.getSessions = async (req, res) => {
  try {
    const { id } = req.params;
    if (!id || !mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid Teacher ID.'
      });
    }

    // Check and update expired sessions
    const now = new Date();
    await Session.updateMany(
      { teacherId: id, status: 'active', expiresAt: { $lt: now } },
      { $set: { status: 'expired' } }
    );

    const sessions = await Session.find({ teacherId: id })
      .sort({ createdAt: -1 })
      .populate('students.studentId', 'name rollNumber email class section');

    return res.status(200).json({
      success: true,
      count: sessions.length,
      sessions
    });
  } catch (error) {
    console.error('Error in getSessions:', error);
    return res.status(500).json({
      success: false,
      message: error.message || 'Server error while fetching sessions.'
    });
  }
};

/**
 * Get single session with live attendance details (ONLY Present Students shown)
 * GET /api/teacher/session/:sessionId
 */
exports.getSessionDetails = async (req, res) => {
  try {
    const { sessionId } = req.params;
    if (!sessionId || !mongoose.Types.ObjectId.isValid(sessionId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid Session ID.'
      });
    }

    const session = await Session.findById(sessionId).populate(
      'students.studentId',
      'name rollNumber email class section'
    );

    if (!session) {
      return res.status(404).json({
        success: false,
        message: 'Session not found.'
      });
    }

    // Check expiration
    if (session.status === 'active' && new Date() > new Date(session.expiresAt)) {
      session.status = 'expired';
      await session.save();
    }

    // Filter ONLY students who have actually marked attendance (Present)
    const presentStudentsList = session.students
      .filter((s) => s.status === 'present' && s.studentId)
      .map((s) => ({
        studentId: s.studentId._id,
        rollNumber: s.studentId.rollNumber,
        name: s.studentId.name,
        email: s.studentId.email,
        class: s.studentId.class,
        section: s.studentId.section,
        status: 'present',
        markedAt: s.markedAt
      }));

    // Sort by markedAt time (most recent first)
    presentStudentsList.sort((a, b) => new Date(b.markedAt) - new Date(a.markedAt));

    const presentCount = presentStudentsList.length;

    return res.status(200).json({
      success: true,
      session: {
        id: session._id,
        code: session.code,
        subject: session.subject,
        class: session.class,
        section: session.section,
        createdAt: session.createdAt,
        expiresAt: session.expiresAt,
        status: session.status,
        teacherLocation: session.teacherLocation,
        durationMinutes: session.durationMinutes || 5,
        radius: session.radius !== undefined ? session.radius : 200,
        presentCount,
        totalStudents: presentCount,
        attendanceList: presentStudentsList
      }
    });
  } catch (error) {
    console.error('Error in getSessionDetails:', error);
    return res.status(500).json({
      success: false,
      message: error.message || 'Server error while fetching session details.'
    });
  }
};

/**
 * Get aggregated attendance report for a teacher / class
 * GET /api/teacher/report/:id
 */
exports.getReport = async (req, res) => {
  try {
    const { id } = req.params; // teacherId
    if (!id || !mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid Teacher ID.'
      });
    }

    const sessions = await Session.find({ teacherId: id })
      .sort({ createdAt: -1 })
      .populate('students.studentId', 'name rollNumber email class section');

    let totalSessions = sessions.length;
    let totalPresentMarked = 0;

    const sessionReports = sessions.map((session) => {
      const presentStudents = session.students.filter((s) => s.status === 'present');
      totalPresentMarked += presentStudents.length;

      return {
        sessionId: session._id,
        subject: session.subject,
        class: session.class,
        section: session.section,
        date: session.createdAt,
        code: session.code,
        status: session.status,
        presentCount: presentStudents.length,
        attendees: session.students.map((st) => ({
          studentId: st.studentId?._id,
          name: st.studentId?.name || 'Unknown',
          rollNumber: st.studentId?.rollNumber || 'N/A',
          markedAt: st.markedAt,
          status: st.status
        }))
      };
    });

    return res.status(200).json({
      success: true,
      teacherId: id,
      totalSessions,
      totalPresentMarked,
      sessionReports
    });
  } catch (error) {
    console.error('Error in getReport:', error);
    return res.status(500).json({
      success: false,
      message: error.message || 'Server error while generating report.'
    });
  }
};

/**
 * Build a styled Word (.docx) table cell
 */
const buildTableCell = (text, { isHeader = false, align = AlignmentType.LEFT } = {}) =>
  new TableCell({
    shading: isHeader
      ? { type: ShadingType.CLEAR, color: 'auto', fill: '1D4ED8' }
      : undefined,
    margins: { top: 100, bottom: 100, left: 140, right: 140 },
    children: [
      new Paragraph({
        alignment: align,
        children: [
          new TextRun({
            text: String(text ?? ''),
            bold: isHeader,
            size: isHeader ? 22 : 20,
            color: isHeader ? 'FFFFFF' : '1E293B',
            font: 'Calibri'
          })
        ]
      })
    ]
  });

/**
 * Build a Word (.docx) Buffer from attendance columns and rows
 */
const generateAttendanceDocxBuffer = async ({ title, subtitle, columns, rows, emptyMessage }) => {
  const tableRows = [
    new TableRow({
      tableHeader: true,
      children: columns.map((col) =>
        buildTableCell(col, {
          isHeader: true,
          align: col === 'S.No' ? AlignmentType.CENTER : AlignmentType.LEFT
        })
      )
    })
  ];

  if (rows.length === 0) {
    tableRows.push(
      new TableRow({
        children: [
          new TableCell({
            columnSpan: columns.length,
            margins: { top: 140, bottom: 140, left: 140, right: 140 },
            children: [
              new Paragraph({
                alignment: AlignmentType.CENTER,
                children: [
                  new TextRun({
                    text: emptyMessage,
                    italics: true,
                    size: 20,
                    color: '64748B',
                    font: 'Calibri'
                  })
                ]
              })
            ]
          })
        ]
      })
    );
  } else {
    rows.forEach((row) => {
      tableRows.push(
        new TableRow({
          children: columns.map((col) =>
            buildTableCell(row[col] ?? '-', {
              align: col === 'S.No' ? AlignmentType.CENTER : AlignmentType.LEFT
            })
          )
        })
      );
    });
  }

  const doc = new Document({
    sections: [
      {
        children: [
          new Paragraph({
            spacing: { after: 80 },
            children: [
              new TextRun({
                text: title,
                bold: true,
                size: 32,
                color: '0F172A',
                font: 'Calibri'
              })
            ]
          }),
          new Paragraph({
            spacing: { after: 240 },
            children: [
              new TextRun({
                text: subtitle,
                size: 20,
                color: '475569',
                font: 'Calibri'
              })
            ]
          }),
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            borders: {
              top: { style: BorderStyle.SINGLE, size: 1, color: 'CBD5E1' },
              bottom: { style: BorderStyle.SINGLE, size: 1, color: 'CBD5E1' },
              left: { style: BorderStyle.SINGLE, size: 1, color: 'CBD5E1' },
              right: { style: BorderStyle.SINGLE, size: 1, color: 'CBD5E1' },
              insideHorizontal: { style: BorderStyle.SINGLE, size: 1, color: 'E2E8F0' },
              insideVertical: { style: BorderStyle.SINGLE, size: 1, color: 'E2E8F0' }
            },
            rows: tableRows
          })
        ]
      }
    ]
  });

  return Packer.toBuffer(doc);
};

/**
 * Download attendance report as a Word (.docx) file
 * GET /api/teacher/download/:id
 * :id can be either a specific sessionId or teacherId
 */
exports.downloadDocx = async (req, res) => {
  try {
    const { id } = req.params;
    if (!id || !mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid Session or Teacher ID.'
      });
    }

    // Check if ID is a session
    const session = await Session.findById(id).populate(
      'students.studentId',
      'name rollNumber email class section'
    );

    let title = 'MyEra Attendance Report';
    let subtitle = '';
    let columns = ['S.No', 'Roll No', 'Name', 'Subject'];
    const rows = [];
    let emptyMessage = 'No attendance records found for the requested query.';
    let filename = `attendance_report_${Date.now()}.docx`;

    if (session) {
      // Single session download — PRESENT students only
      filename = `Attendance_${session.subject.replace(/[^a-zA-Z0-9_-]/g, '_')}_${new Date(session.createdAt).toISOString().split('T')[0]}.docx`;

      const presentStudents = session.students
        .filter((s) => s.status === 'present' && s.studentId)
        .sort((a, b) => new Date(a.markedAt) - new Date(b.markedAt));

      title = `Attendance Report — ${session.subject}`;
      subtitle = `Class: ${session.class}-${session.section}  |  Date: ${new Date(session.createdAt).toLocaleDateString()}  |  Present: ${presentStudents.length}`;
      emptyMessage = 'No students marked present in this session.';

      presentStudents.forEach((s, i) => {
        rows.push({
          'S.No': i + 1,
          'Roll No': s.studentId.rollNumber || 'N/A',
          Name: s.studentId.name || 'N/A',
          Subject: session.subject
        });
      });
    } else {
      // Teacher-level download — all sessions, PRESENT only
      const teacher = await Teacher.findById(id);
      if (!teacher) {
        return res.status(404).json({
          success: false,
          message: 'Record not found for given ID.'
        });
      }

      const sessions = await Session.find({ teacherId: id })
        .sort({ createdAt: -1 })
        .populate('students.studentId', 'name rollNumber');

      const subjectFilter = req.query.subject ? req.query.subject.trim() : null;
      filename = subjectFilter
        ? `Attendance_${teacher.name.replace(/\s+/g, '_')}_${subjectFilter.replace(/[^a-zA-Z0-9_-]/g, '_')}.docx`
        : `Attendance_${teacher.name.replace(/\s+/g, '_')}.docx`;

      columns = ['S.No', 'Roll No', 'Name', 'Subject', 'Date'];

      let rowIndex = 1;
      sessions.forEach((s) => {
        if (subjectFilter && s.subject.toLowerCase() !== subjectFilter.toLowerCase()) return;
        const presentList = s.students.filter((st) => st.status === 'present' && st.studentId);
        presentList.forEach((st) => {
          rows.push({
            'S.No': rowIndex++,
            'Roll No': st.studentId.rollNumber || 'N/A',
            Name: st.studentId.name || 'N/A',
            Subject: s.subject,
            Date: new Date(s.createdAt).toLocaleDateString()
          });
        });
      });

      title = `Attendance Report — ${teacher.name}`;
      subtitle = `Subject: ${subjectFilter || 'All Subjects'}  |  Total Present Records: ${rows.length}`;
      emptyMessage = 'No present records found.';
    }

    const docxBuffer = await generateAttendanceDocxBuffer({
      title,
      subtitle,
      columns,
      rows,
      emptyMessage
    });

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    );
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.send(docxBuffer);
  } catch (error) {
    console.error('Error in downloadDocx:', error);
    return res.status(500).json({
      success: false,
      message: error.message || 'Server error while generating DOCX file.'
    });
  }
};
