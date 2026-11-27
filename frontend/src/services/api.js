import axios from 'axios';

const isDev = import.meta.env.DEV;
const BASE_URL = (isDev && !import.meta.env.VITE_FORCE_REMOTE) ? '' : (import.meta.env.VITE_API_URL || '');

const api = axios.create({
  baseURL: BASE_URL ? `${BASE_URL}/api` : '/api',
  headers: {
    'Content-Type': 'application/json',
  },
});

// Request interceptor: Attach JWT Bearer Token if available in localStorage
api.interceptors.request.use(
  (config) => {
    const token = localStorage.getItem('myera_token');
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => Promise.reject(error)
);

// Response interceptor: Handle unauthorized/expired/corrupted token
api.interceptors.response.use(
  (response) => response,
  (error) => {
    const status = error.response?.status;
    const msg = error.response?.data?.message?.toLowerCase() || '';
    const isTokenFailure = status === 401 || (status === 403 && msg.includes('token'));
    if (isTokenFailure) {
      const isLoginRequest = error.config?.url?.includes('/auth/');
      if (!isLoginRequest) {
        localStorage.removeItem('myera_token');
        localStorage.removeItem('myera_user');
        window.dispatchEvent(new Event('auth:unauthorized'));
      }
    }
    return Promise.reject(error);
  }
);

export const authAPI = {
  teacherLogin: (data) => api.post('/auth/teacher-login', data),
  studentLogin: (data) => api.post('/auth/student-login', data),
  registerTeacher: (data) => api.post('/auth/register-teacher', data),
  registerStudent: (data) => api.post('/auth/register-student', data),
};

export const teacherAPI = {
  addTimetable: (data) => api.post('/teacher/timetable', data),
  getTimetable: (teacherId) => api.get(`/teacher/timetable/${teacherId}`),
  startSession: (data) => api.post('/teacher/start-session', data),
  extendSession: (data) => api.post('/teacher/extend-session', data),
  endSession: (data) => api.post('/teacher/end-session', data),
  getSessions: (teacherId) => api.get(`/teacher/sessions/${teacherId}`),
  getSessionDetails: (sessionId) => api.get(`/teacher/session/${sessionId}`),
  getReport: (teacherId) => api.get(`/teacher/report/${teacherId}`),
  getDownloadUrl: (id) => `${BASE_URL}/api/teacher/download/${id}`,
  downloadDocx: (id) => api.get(`/teacher/download/${id}`, { responseType: 'blob' }),
  downloadDocxBySubject: (teacherId, subject) => api.get(`/teacher/download/${teacherId}`, { params: { subject }, responseType: 'blob' }),
  deleteSession: (sessionId) => api.delete(`/teacher/session/${sessionId}`),
};

export const studentAPI = {
  markAttendance: (data) => api.post('/student/mark-attendance', data),
  getAttendanceStrip: (studentId) => api.get(`/student/strip/${studentId}`),
  getAttendanceHistory: (studentId) => api.get(`/student/history/${studentId}`),
  getTimetable: (studentId) => api.get(`/student/timetable/${studentId}`),
};

export const notificationAPI = {
  saveToken: (data) => api.post('/notifications/save-token', data),
  testReminder: (data) => api.post('/notifications/test-reminder', data),
  sendClassReminder: (data) => api.post('/notifications/send-class-reminder', data),
};

export default api;
