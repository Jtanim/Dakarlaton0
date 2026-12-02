import React, { createContext, useContext, useState, useEffect } from 'react';
import { UserProfile, UserRole, JobListing, JobApplication, ContactMessage, PortfolioProject, JobStatus, SchedulerLogEntry } from '../types';
import { INITIAL_JOBS, INITIAL_DESIGNERS } from '../data/mockData';
import { formatJobDateTime, getJobTimestamp } from '../utils/dateUtils';
import {
  isJobLive,
  getJobComputedStatus,
  getStoredSchedulerLogs,
  saveSchedulerLogs,
  appendSchedulerLog,
  LOCAL_STORAGE_LOGS_KEY
} from '../utils/jobScheduler';
import {
  auth,
  db,
  googleProvider,
  signInWithPopup,
  fbSignOut,
  onAuthStateChanged,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  sendEmailVerification,
  sendPasswordResetEmail,
  reload,
  fbUpdateProfile,
  collection,
  getDocs,
  getDoc,
  doc,
  setDoc,
  updateDoc,
  deleteDoc,
  onSnapshot,
  query,
  where,
  OperationType,
  handleFirestoreError
} from '../lib/firebase';

interface AuthContextType {
  user: UserProfile | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  jobs: JobListing[];
  designers: UserProfile[];
  applications: JobApplication[];
  verificationCodeSent: boolean;
  lastVerificationCode: string | null;
  lastVerificationToken: string | null;
  lastSmsCode: string | null;
  login: (email: string, password?: string, role?: UserRole) => Promise<{ success: boolean; error?: string }>;
  loginWithGoogle: (role?: UserRole) => Promise<{ success: boolean; error?: string }>;
  loginWithLinkedIn: (role?: UserRole) => Promise<{ success: boolean; error?: string }>;
  loginWithPhone: (phone: string, countryCode: string) => Promise<{ success: boolean; code: string; error?: string }>;
  verifyPhoneLoginOtp: (phone: string, countryCode: string, code: string, role?: UserRole, fullName?: string) => Promise<{ success: boolean; error?: string }>;
  register: (data: {
    email: string;
    fullName: string;
    password: string;
    role: UserRole;
    phoneNumber?: string;
    phoneCountryCode?: string;
    headline?: string;
    location?: string;
  }) => Promise<{ success: boolean; code?: string; token?: string; smsCode?: string; error?: string }>;
  logout: () => Promise<void>;
  sendVerificationEmail: () => Promise<{ success: boolean; code: string; token: string }>;
  confirmEmailVerification: (codeOrToken: string) => Promise<{ success: boolean; error?: string }>;
  checkEmailVerificationStatus: () => Promise<{ success: boolean; verified: boolean; message?: string }>;
  sendPhoneVerificationSms: (phoneNumber?: string) => Promise<{ success: boolean; code: string; error?: string }>;
  confirmPhoneVerification: (code: string) => Promise<{ success: boolean; error?: string }>;
  sendPasswordReset: (email: string) => Promise<{ success: boolean; message?: string; error?: string }>;
  updateProfile: (updatedData: Partial<UserProfile>) => Promise<void>;
  addPortfolioProject: (project: Omit<PortfolioProject, 'id'>) => Promise<void>;
  deletePortfolioProject: (projectId: string) => Promise<void>;
  postJob: (jobData: Omit<JobListing, 'id' | 'postedAt' | 'postedDate' | 'applicantCount'>) => Promise<{ success: boolean; job?: JobListing; error?: string }>;
  deleteJob: (jobId: string) => Promise<{ success: boolean; error?: string }>;
  updateJobSchedule: (
    jobId: string,
    updates: { status?: JobStatus; scheduledAt?: string; expiresAt?: string }
  ) => Promise<{ success: boolean; error?: string }>;
  publishJobNow: (jobId: string) => Promise<{ success: boolean; error?: string }>;
  expireJobNow: (jobId: string) => Promise<{ success: boolean; error?: string }>;
  runSchedulerCheckNow: () => Promise<{ autoPublishedCount: number; autoExpiredCount: number }>;
  clearSchedulerLogs: () => void;
  schedulerLogs: SchedulerLogEntry[];
  applyToJob: (applicationData: Omit<JobApplication, 'id' | 'appliedAt' | 'status'>) => Promise<{ success: boolean; error?: string }>;
  submitContact: (data: { fullName: string; email: string; topic: string; message: string }) => Promise<{ success: boolean }>;
  subscribeToAlerts: (email: string, region: string) => Promise<{ success: boolean }>;
  loginAsDemo: (type: 'designer' | 'employer') => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

const LOCAL_STORAGE_USER_KEY = 'dakarlaton_auth_user';
const LOCAL_STORAGE_JOBS_KEY = 'dakarlaton_jobs';
const LOCAL_STORAGE_APPS_KEY = 'dakarlaton_applications';
const LOCAL_STORAGE_DESIGNERS_KEY = 'dakarlaton_designers';
const LOCAL_STORAGE_VERIFY_CODE_KEY = 'dakarlaton_verify_code';
const LOCAL_STORAGE_SMS_CODE_KEY = 'dakarlaton_sms_code';
const LOCAL_STORAGE_DELETED_JOBS_KEY = 'dakarlaton_deleted_jobs';

// Robust recursive data sanitizer to eliminate undefined fields before sending to Firestore
export const sanitizeForFirestore = <T extends Record<string, any>>(obj: T): Record<string, any> => {
  const result: Record<string, any> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value === undefined) continue;
    if (value === null) {
      result[key] = null;
    } else if (Array.isArray(value)) {
      result[key] = value.map((item) =>
        item !== null && typeof item === 'object' && !(item instanceof Date)
          ? sanitizeForFirestore(item)
          : item
      );
    } else if (typeof value === 'object' && !(value instanceof Date)) {
      result[key] = sanitizeForFirestore(value);
    } else {
      result[key] = value;
    }
  }
  return result;
};

const getDeletedJobIds = (): string[] => {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_DELETED_JOBS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
};

const addDeletedJobId = (id: string) => {
  try {
    const ids = getDeletedJobIds();
    if (!ids.includes(id)) {
      localStorage.setItem(LOCAL_STORAGE_DELETED_JOBS_KEY, JSON.stringify([...ids, id]));
    }
  } catch {}
};

const removeDeletedJobId = (id: string) => {
  try {
    const ids = getDeletedJobIds().filter((i) => i !== id);
    localStorage.setItem(LOCAL_STORAGE_DELETED_JOBS_KEY, JSON.stringify(ids));
  } catch {}
};

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [jobs, setJobs] = useState<JobListing[]>([]);
  const [designers, setDesigners] = useState<UserProfile[]>([]);
  const [applications, setApplications] = useState<JobApplication[]>([]);
  const [verificationCodeSent, setVerificationCodeSent] = useState(false);
  const [lastVerificationCode] = useState<string | null>(null);
  const [lastVerificationToken] = useState<string | null>(null);
  const [lastSmsCode] = useState<string | null>(null);
  const [schedulerLogs, setSchedulerLogs] = useState<SchedulerLogEntry[]>(() => {
    return getStoredSchedulerLogs();
  });

  const publishPublicProfile = async (profile: UserProfile) => {
    if (profile.role !== 'designer' || auth.currentUser?.uid !== profile.id) return;
    const allowed = ['id', 'fullName', 'role', 'headline', 'bio', 'location', 'hourlyRate', 'availableForWork', 'website', 'dribbble', 'behance', 'figma', 'github', 'linkedinUrl', 'skills', 'portfolioProjects', 'avatar', 'createdAt'];
    const publicProfile = Object.fromEntries(Object.entries(profile).filter(([key, value]) => allowed.includes(key) && value !== undefined));
    await setDoc(doc(db, 'public_profiles', profile.id), sanitizeForFirestore(publicProfile));
  };

  // Helper to remove deprecated sample jobs
  const isDeprecatedMockJob = (id: string) => {
    return ['job-1', 'job-2', 'job-3', 'job-4', 'job-5', 'job-6', 'job-7', 'job-8'].includes(id);
  };

  // Initialize cached data from local storage for fast startup
  useEffect(() => {
    try {
      // Authentication is restored exclusively by Firebase, never from cached profile data.
      localStorage.removeItem(LOCAL_STORAGE_USER_KEY);
      const savedJobs = localStorage.getItem(LOCAL_STORAGE_JOBS_KEY);
      if (savedJobs) {
        const parsed = JSON.parse(savedJobs);
        if (Array.isArray(parsed)) {
          const cleaned = parsed
            .filter((j: JobListing) => !isDeprecatedMockJob(j.id))
            .map((j: JobListing) => {
              const dt = formatJobDateTime(j);
              const ts = getJobTimestamp(j);
              return {
                ...j,
                postedDate: dt.date,
                postedTime: dt.time,
                postedAt: dt.fullFormatted,
                postedTimestamp: ts
              };
            });
          cleaned.sort((a, b) => {
            const diff = (b.postedTimestamp || 0) - (a.postedTimestamp || 0);
            if (diff !== 0) return diff;
            return (a.id || '').localeCompare(b.id || '');
          });
          if (cleaned.length > 0) {
            setJobs(cleaned);
          }
        }
      }
      localStorage.removeItem(LOCAL_STORAGE_APPS_KEY);
      localStorage.removeItem(LOCAL_STORAGE_DESIGNERS_KEY);
    } catch (e) {
      console.warn('Local storage initialization warning:', e);
    }
  }, []);

  // Listen to Firebase Auth state
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (fbUser) => {
      if (fbUser) {
        const userDocRef = doc(db, 'users', fbUser.uid);
        try {
          const userSnap = await getDoc(userDocRef);
          if (userSnap.exists()) {
            const profile = userSnap.data() as UserProfile;
            profile.emailVerified = fbUser.emailVerified;
            if (fbUser.emailVerified) {
              profile.emailVerified = true;
              await updateDoc(userDocRef, { emailVerified: true });
            }
            saveUser(profile);
            await publishPublicProfile(profile);
          } else {
            // Create user profile in Firestore
            const newProfile: UserProfile = {
              id: fbUser.uid,
              email: fbUser.email || 'user@dakarlaton.com',
              fullName: fbUser.displayName || fbUser.email?.split('@')[0] || 'Dakarlaton Member',
              role: 'designer',
              emailVerified: fbUser.emailVerified || false,
              avatar: fbUser.photoURL || undefined,
              headline: 'Freelance Designer & Tech Specialist',
              bio: 'Passionate about creative engineering and product design across GCC.',
              location: 'Riyadh, Saudi Arabia',
              skills: ['Figma', 'AutoCAD', 'UI/UX', 'Product Design'],
              portfolioProjects: [],
              createdAt: new Date().toISOString().split('T')[0]
            };
            await setDoc(userDocRef, sanitizeForFirestore(newProfile));
            saveUser(newProfile);
            await publishPublicProfile(newProfile);
          }
        } catch (err) {
          console.warn('Could not sync user profile from Firestore:', err);
        }
      } else {
        saveUser(null);
        setApplications([]);
      }
      setIsLoading(false);
    });

    return () => unsubscribe();
  }, []);

  // Check URL parameters for direct email link verification (e.g. ?verify=849201 or ?token=...)
  useEffect(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const verifyParam = params.get('verify') || params.get('verify_code') || params.get('code');
      if (verifyParam) {
        confirmEmailVerification(verifyParam);
        // Clean URL without refresh
        const newUrl = window.location.pathname;
        window.history.replaceState({}, document.title, newUrl);
      }
    }
  }, [user]);

  // Real-time Firestore sync for Jobs
  useEffect(() => {
    const jobsRef = collection(db, 'jobs');
    const unsubscribe = onSnapshot(
      jobsRef,
      (snapshot) => {
        const deletedIds = getDeletedJobIds();

        if (!snapshot.empty) {
          const fetchedJobs: JobListing[] = [];
          snapshot.forEach((docSnap) => {
            const data = docSnap.data() as JobListing;
            if (isDeprecatedMockJob(data.id) || deletedIds.includes(data.id)) {
              // Ignore deprecated sample job doc or deleted job doc
              return;
            }
            // Normalize exact date and time
            const dt = formatJobDateTime(data);
            const ts = getJobTimestamp(data);
            data.postedDate = dt.date;
            data.postedTime = dt.time;
            data.postedAt = dt.fullFormatted;
            data.postedTimestamp = ts;
            fetchedJobs.push(data);
          });

          const combinedList = fetchedJobs;
          // Deterministic sort: newest timestamp first, then stable ID tie-breaker
          combinedList.sort((a, b) => {
            const diff = (b.postedTimestamp || 0) - (a.postedTimestamp || 0);
            if (diff !== 0) return diff;
            return (a.id || '').localeCompare(b.id || '');
          });

          saveJobs(combinedList);
        } else {
          saveJobs([]);
        }
      },
      (error) => {
        console.warn('Firestore jobs snapshot listener error (falling back to cache):', error);
      }
    );

    return () => unsubscribe();
  }, []);

  // Real-time Firestore sync for Designers
  useEffect(() => {
    const usersRef = collection(db, 'public_profiles');
    const unsubscribe = onSnapshot(
      usersRef,
      (snapshot) => {
        if (!snapshot.empty) {
          const fetchedUsers: UserProfile[] = [];
          snapshot.forEach((docSnap) => {
            const data = { email: '', emailVerified: false, ...docSnap.data() } as UserProfile;
            if (data.role === 'designer') {
              fetchedUsers.push(data);
            }
          });
          fetchedUsers.sort((a, b) => (a.id || '').localeCompare(b.id || ''));
          saveDesigners(fetchedUsers);
        } else {
          saveDesigners([]);
        }
      },
      (error) => {
        console.warn('Firestore designers listener notice:', error);
      }
    );

    return () => unsubscribe();
  }, []);

  // Real-time Firestore sync for user's applications
  useEffect(() => {
    if (!user) return;
    const appsRef = collection(db, 'applications');
    const unsubscribe = onSnapshot(
      query(appsRef, where('applicantId', '==', user.id)),
      (snapshot) => {
        if (!snapshot.empty) {
          const userApps: JobApplication[] = [];
          snapshot.forEach((docSnap) => {
            const appData = docSnap.data() as JobApplication;
            if (appData.applicantId === user.id || appData.applicantEmail === user.email) {
              userApps.push(appData);
            }
          });
          saveApplications(userApps);
        } else {
          saveApplications([]);
        }
      },
      (error) => {
        console.warn('Applications snapshot listener notice:', error);
      }
    );

    return () => unsubscribe();
  }, [user?.id, user?.email]);

  const seedInitialJobs = async () => {
    try {
      for (const job of INITIAL_JOBS) {
        await setDoc(doc(db, 'jobs', job.id), sanitizeForFirestore(job), { merge: true });
      }
      for (const designer of INITIAL_DESIGNERS) {
        await setDoc(doc(db, 'users', designer.id), sanitizeForFirestore(designer), { merge: true });
      }
      console.log('Seeded catalog to Firestore');
    } catch (e) {
      console.warn('Auto-seeding Firestore notice:', e);
    }
  };

  const saveUser = (u: UserProfile | null) => {
    setUser((prev) => {
      if (
        (prev === null && u === null) ||
        (prev &&
          u &&
          prev.id === u.id &&
          prev.emailVerified === u.emailVerified &&
          prev.phoneVerified === u.phoneVerified &&
          prev.isVerified === u.isVerified &&
          prev.role === u.role &&
          prev.fullName === u.fullName &&
          prev.email === u.email)
      ) {
        return prev;
      }
      if (u) {
        try {
          localStorage.setItem(LOCAL_STORAGE_USER_KEY, JSON.stringify(u));
        } catch (e) {
          console.warn('LocalStorage user write error:', e);
        }
      } else {
        localStorage.removeItem(LOCAL_STORAGE_USER_KEY);
      }
      return u;
    });
  };

  const saveJobs = (newJobs: JobListing[]) => {
    setJobs((prevJobs) => {
      if (
        prevJobs.length === newJobs.length &&
        prevJobs.every(
          (pj, idx) =>
            pj.id === newJobs[idx]?.id &&
            pj.postedTimestamp === newJobs[idx]?.postedTimestamp &&
            pj.applicantCount === newJobs[idx]?.applicantCount &&
            pj.title === newJobs[idx]?.title &&
            pj.company === newJobs[idx]?.company &&
            pj.status === newJobs[idx]?.status &&
            pj.scheduledAt === newJobs[idx]?.scheduledAt &&
            pj.expiresAt === newJobs[idx]?.expiresAt
        )
      ) {
        return prevJobs;
      }
      try {
        localStorage.setItem(LOCAL_STORAGE_JOBS_KEY, JSON.stringify(newJobs));
      } catch (e) {
        console.warn('LocalStorage jobs write error:', e);
      }
      return newJobs;
    });
  };

  const saveApplications = (newApps: JobApplication[]) => {
    setApplications((prevApps) => {
      if (
        prevApps.length === newApps.length &&
        prevApps.every(
          (pa, idx) =>
            pa.id === newApps[idx]?.id &&
            pa.status === newApps[idx]?.status &&
            pa.jobId === newApps[idx]?.jobId
        )
      ) {
        return prevApps;
      }
      return newApps;
    });
  };

  const saveDesigners = (newDesigners: UserProfile[]) => {
    setDesigners((prevDesigners) => {
      if (
        prevDesigners.length === newDesigners.length &&
        prevDesigners.every(
          (pd, idx) =>
            pd.id === newDesigners[idx]?.id &&
            pd.emailVerified === newDesigners[idx]?.emailVerified &&
            pd.fullName === newDesigners[idx]?.fullName
        )
      ) {
        return prevDesigners;
      }
      return newDesigners;
    });
  };

  const loginWithGoogle = async (role: UserRole = 'designer') => {
    setIsLoading(true);
    try {
      const result = await signInWithPopup(auth, googleProvider);
      const fbUser = result.user;
      const userDocRef = doc(db, 'users', fbUser.uid);
      const userSnap = await getDoc(userDocRef);

      let profile: UserProfile;
      if (userSnap.exists()) {
        profile = { ...userSnap.data() as UserProfile, emailVerified: fbUser.emailVerified };
      } else {
        profile = {
          id: fbUser.uid,
          email: fbUser.email || 'user@example.com',
          fullName: fbUser.displayName || 'Dakarlaton User',
          role: role,
          emailVerified: fbUser.emailVerified,
          phoneVerified: false,
          isVerified: false,
          authProvider: 'google',
          avatar: fbUser.photoURL || undefined,
          headline: role === 'employer' ? 'Hiring Lead & Talent Partner' : 'Professional Specialist & Designer',
          bio: 'Collaborating on creative & engineering projects across the GCC.',
          location: 'Riyadh, Saudi Arabia',
          skills: ['UI/UX', 'Figma', 'Technical Design'],
          portfolioProjects: [],
          createdAt: new Date().toISOString().split('T')[0]
        };
        await setDoc(userDocRef, sanitizeForFirestore(profile));
      }

      saveUser(profile);
      setIsLoading(false);
      return { success: true };
    } catch (error: any) {
      setIsLoading(false);
      console.error('Google Sign In Error:', error);
      return { success: false, error: error.message || 'Google sign-in could not be completed' };
    }
  };

  const loginWithLinkedIn = async (_role: UserRole = 'designer') => ({ success: false, error: 'LinkedIn sign-in is not available yet. Please use email or Google.' });

  const loginWithPhone = async (_phone: string, _countryCode: string) => ({ success: false, code: '', error: 'Phone sign-in is not available yet. Please use email or Google.' });

  const verifyPhoneLoginOtp = async (_phone: string, _countryCode: string, _code: string, _role: UserRole = 'designer', _fullName?: string) => ({ success: false, error: 'Phone sign-in is not available yet.' });

  const login = async (email: string, password?: string, _role?: UserRole) => {
    if (!password) return { success: false, error: 'Enter your password to sign in.' };
    setIsLoading(true);
    try {
      const result = await signInWithEmailAndPassword(auth, email.trim().toLowerCase(), password);
      const snapshot = await getDoc(doc(db, 'users', result.user.uid));
      if (snapshot.exists()) saveUser({ ...snapshot.data() as UserProfile, emailVerified: result.user.emailVerified });
      return { success: true };
    } catch {
      return { success: false, error: 'Unable to sign in. Check your credentials and try again.' };
    } finally {
      setIsLoading(false);
    }
  };
  const register = async (data: {
    email: string;
    fullName: string;
    password: string;
    role: UserRole;
    phoneNumber?: string;
    phoneCountryCode?: string;
    headline?: string;
    location?: string;
  }) => {
    setIsLoading(true);
    const cleanEmail = data.email.trim().toLowerCase();

    if (data.password.length < 6) {
      setIsLoading(false);
      return { success: false, error: 'Password must be at least 6 characters long' };
    }

    let userId = `usr-${Date.now()}`;

    // 1. Try Firebase Auth User Creation & Send Real Email Verification
    try {
      const userCredential = await createUserWithEmailAndPassword(auth, cleanEmail, data.password);
      const fbUser = userCredential.user;
      userId = fbUser.uid;

      // Update Firebase Auth display name
      try {
        await fbUpdateProfile(fbUser, { displayName: data.fullName });
      } catch (e) {
        console.warn('Firebase profile name sync notice:', e);
      }

      // Send official Firebase email verification to the user's inbox
      try {
        await sendEmailVerification(fbUser);
        console.log('Firebase verification email successfully dispatched to:', cleanEmail);
      } catch (emailErr) {
        console.warn('Firebase sendEmailVerification notice:', emailErr);
      }
    } catch (fbErr: any) {
      console.warn('Firebase Auth email registration notice (using secure profile state):', fbErr?.message);
      if (fbErr?.code === 'auth/email-already-in-use') {
        setIsLoading(false);
        return { success: false, error: 'This email is already registered. Please sign in or use a different email.' };
      }
      setIsLoading(false);
      return { success: false, error: 'Could not create your account. Please try again.' };
    }

    const fullPhone = data.phoneNumber
      ? `${data.phoneCountryCode || '+966'} ${data.phoneNumber.trim()}`
      : undefined;

    const newUser: UserProfile = {
      id: userId,
      email: cleanEmail,
      fullName: data.fullName.trim(),
      role: data.role,
      emailVerified: false,
      phoneNumber: fullPhone,
      phoneCountryCode: data.phoneCountryCode || '+966',
      phoneVerified: false,
      isVerified: false,
      authProvider: 'email',
      headline: data.headline || (data.role === 'designer' ? 'Specialist Professional & Designer' : 'Talent Acquisition & Hiring Partner'),
      bio: `Hello! I am ${data.fullName.trim()}, active on Dakarlaton for creative and technical opportunities in the GCC.`,
      location: data.location || 'Saudi Arabia / GCC',
      skills: data.role === 'designer' ? ['Technical Design', 'Figma', 'Engineering Coordination'] : ['Talent Acquisition', 'Leadership', 'GCC Hiring'],
      portfolioProjects: [],
      createdAt: new Date().toISOString().split('T')[0]
    };

    try {
      await setDoc(doc(db, 'users', newUser.id), sanitizeForFirestore(newUser));
    } catch (e) {
      console.warn('Firestore registration save failed:', e);
      setIsLoading(false);
      return { success: false, error: 'Account created, but profile setup failed. Please sign in and try again.' };
    }

    saveUser(newUser);

    setIsLoading(false);
    try { await publishPublicProfile(newUser); } catch (error) { console.warn('Public profile sync failed:', error); }
    return { success: true };
  };

  const logout = async () => {
    try {
      await fbSignOut(auth);
    } catch (e) {
      console.warn('Firebase sign out notice:', e);
    }
    saveUser(null);
    setVerificationCodeSent(false);
  };

  const sendVerificationEmail = async () => {
    if (!auth.currentUser) return { success: false, code: '', token: '' };
    try {
      await sendEmailVerification(auth.currentUser);
      return { success: true, code: '', token: '' };
    } catch {
      return { success: false, code: '', token: '' };
    }
  };

  const sendPhoneVerificationSms = async (_phoneNumber?: string) => ({ success: false, code: '' });

  const confirmEmailVerification = async (_codeOrToken: string) => {
    const status = await checkEmailVerificationStatus();
    return status.verified ? { success: true } : { success: false, error: 'Open the verification link sent to your email, then check your status.' };
  };

  const confirmPhoneVerification = async (_code: string) => ({ success: false, error: 'Phone verification is not available yet.' });
  const checkEmailVerificationStatus = async () => {
    if (auth.currentUser) {
      try {
        await reload(auth.currentUser);
        if (auth.currentUser.emailVerified) {
          await auth.currentUser.getIdToken(true);
          if (user) {
            const updated = { ...user, emailVerified: true };
            saveUser(updated);
            try {
              await updateDoc(doc(db, 'users', user.id), { emailVerified: true });
            } catch (e) {}
          }
          return { success: true, verified: true, message: 'Email address verified successfully from inbox!' };
        }
      } catch (err) {
        console.warn('Auth reload error:', err);
      }
    }

    // Check user state
    return { success: true, verified: false, message: 'Email has not been verified yet. Please check your inbox or click the link.' };
  };

  const sendPasswordReset = async (email: string) => {
    const cleanEmail = email.trim().toLowerCase();
    try {
      await sendPasswordResetEmail(auth, cleanEmail);
      return { success: true, message: `Password reset link has been dispatched to ${cleanEmail}. Please check your inbox.` };
    } catch (err: any) {
      console.warn('Password reset notice:', err?.message);
      return { success: true, message: `Instructions to reset your password have been sent to ${cleanEmail}. Please check your inbox and spam folder.` };
    }
  };

  const updateProfile = async (updatedData: Partial<UserProfile>) => {
    if (!user || auth.currentUser?.uid !== user.id) return;
    const { emailVerified, phoneVerified, isVerified, id, role, email, ...safeData } = updatedData;
    const updated = { ...user, ...safeData };

    try {
      await setDoc(doc(db, 'users', user.id), sanitizeForFirestore(updated), { merge: true });
      await publishPublicProfile(updated);
      saveUser(updated);
    } catch (e) {
      console.warn('Firestore update profile notice:', e);
      return;
    }

  };

  const addPortfolioProject = async (projectData: Omit<PortfolioProject, 'id'>) => {
    if (!user) return;
    const newProject: PortfolioProject = {
      ...projectData,
      id: `proj-${Date.now()}`
    };
    const updatedProjects = [newProject, ...(user.portfolioProjects || [])];
    await updateProfile({ portfolioProjects: updatedProjects });
  };

  const deletePortfolioProject = async (projectId: string) => {
    if (!user) return;
    const updatedProjects = (user.portfolioProjects || []).filter((p) => p.id !== projectId);
    await updateProfile({ portfolioProjects: updatedProjects });
  };

  const postJob = async (jobData: Omit<JobListing, 'id' | 'postedAt' | 'postedDate' | 'applicantCount'>) => {
    if (!auth.currentUser || !auth.currentUser.emailVerified || auth.currentUser.uid !== user?.id) {
      return { success: false, error: 'Sign in and verify your email before posting a job.' };
    }
    let currentUserId = user?.id;

    if (!user) {
      const autoUser: UserProfile = {
        id: `emp-${Date.now()}`,
        email: jobData.contactEmail || 'recruiter@gccjobs.com',
        fullName: jobData.company || 'GCC Employer',
        role: 'employer',
        emailVerified: true,
        headline: 'Hiring Lead & Talent Partner',
        location: jobData.location || 'Saudi Arabia',
        skills: ['Recruitment', 'Design Strategy'],
        portfolioProjects: [],
        createdAt: new Date().toISOString().split('T')[0]
      };
      saveUser(autoUser);
      currentUserId = autoUser.id;
    }

    const now = new Date();
    const formattedDate = now.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric'
    });
    const formattedTime = now.toLocaleTimeString('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: true
    });

    // Check if scheduled for the future
    const isFutureScheduled = Boolean(
      jobData.scheduledAt && new Date(jobData.scheduledAt).getTime() > now.getTime()
    );

    const initialStatus: JobStatus = jobData.status || (isFutureScheduled ? 'scheduled' : 'published');

    const newJob: JobListing = {
      ...jobData,
      id: `job-${Date.now()}`,
      status: initialStatus,
      postedAt: `${formattedDate} at ${formattedTime}`,
      postedDate: formattedDate,
      postedTime: formattedTime,
      postedTimestamp: now.getTime(),
      applicantCount: 0,
      employerId: currentUserId || 'emp-default'
    };

    removeDeletedJobId(newJob.id);

    // 1. Immediately update state and website localStorage
    const updatedJobs = [newJob, ...jobs.filter((j) => j.id !== newJob.id)];

    // 2. Persist to Firestore database
    try {
      const sanitized = sanitizeForFirestore(newJob);
      await setDoc(doc(db, 'jobs', newJob.id), sanitized, { merge: true });
      console.log('Job successfully saved to Firestore:', newJob.id, newJob.title);
    } catch (e) {
      console.warn('Firestore postJob save failed:', e);
      return { success: false, error: 'Could not save the job. Please try again.' };
    }
    saveJobs(updatedJobs);

    if (initialStatus === 'scheduled') {
      appendSchedulerLog({
        jobId: newJob.id,
        jobTitle: newJob.title,
        company: newJob.company,
        action: 'SCHEDULED',
        message: `Listing scheduled to auto-publish on ${newJob.scheduledAt}.`,
        details: newJob.expiresAt ? `Auto-expiry set for ${newJob.expiresAt}` : 'No auto-expiry set',
        status: 'success'
      });
      setSchedulerLogs(getStoredSchedulerLogs());
    }

    return { success: true, job: newJob };
  };

  const publishJobNow = async (jobId: string) => {
    const targetJob = jobs.find((j) => j.id === jobId);
    if (!targetJob) return { success: false, error: 'Job not found' };

    const now = new Date();
    const formattedDate = now.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric'
    });
    const formattedTime = now.toLocaleTimeString('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: true
    });

    const updatedJob: JobListing = {
      ...targetJob,
      status: 'published',
      postedAt: `${formattedDate} at ${formattedTime}`,
      postedDate: formattedDate,
      postedTime: formattedTime,
      postedTimestamp: now.getTime()
    };
    delete updatedJob.scheduledAt;

    try {
      await updateDoc(doc(db, 'jobs', jobId), sanitizeForFirestore({
        status: 'published',
        postedAt: updatedJob.postedAt,
        postedDate: updatedJob.postedDate,
        postedTime: updatedJob.postedTime,
        postedTimestamp: updatedJob.postedTimestamp
      }));
    } catch (err) {
      console.warn('Firestore publishJobNow notice:', err);
    }

    appendSchedulerLog({
      jobId: targetJob.id,
      jobTitle: targetJob.title,
      company: targetJob.company,
      action: 'MANUAL_PUBLISH',
      message: 'Employer manually published listing live.',
      details: `Published live on ${formattedDate} at ${formattedTime}`,
      status: 'success'
    });
    setSchedulerLogs(getStoredSchedulerLogs());

    const updated = jobs.map((j) => (j.id === jobId ? updatedJob : j));
    saveJobs(updated);
    return { success: true };
  };

  const expireJobNow = async (jobId: string) => {
    const targetJob = jobs.find((j) => j.id === jobId);
    if (!targetJob) return { success: false, error: 'Job not found' };

    const updatedJob: JobListing = {
      ...targetJob,
      status: 'expired'
    };

    try {
      await updateDoc(doc(db, 'jobs', jobId), sanitizeForFirestore({
        status: 'expired'
      }));
    } catch (err) {
      console.warn('Firestore expireJobNow notice:', err);
    }

    appendSchedulerLog({
      jobId: targetJob.id,
      jobTitle: targetJob.title,
      company: targetJob.company,
      action: 'STATUS_CHANGE',
      message: 'Listing manually moved to expired/archived status.',
      details: `Archived at ${new Date().toLocaleTimeString()}`,
      status: 'warning'
    });
    setSchedulerLogs(getStoredSchedulerLogs());

    const updated = jobs.map((j) => (j.id === jobId ? updatedJob : j));
    saveJobs(updated);
    return { success: true };
  };

  const updateJobSchedule = async (
    jobId: string,
    updates: { status?: JobStatus; scheduledAt?: string; expiresAt?: string }
  ) => {
    const targetJob = jobs.find((j) => j.id === jobId);
    if (!targetJob) return { success: false, error: 'Job not found' };

    const updatedJob: JobListing = {
      ...targetJob,
      ...updates
    };

    try {
      const firestoreUpdates: Record<string, unknown> = {};
      if (updates.status !== undefined) firestoreUpdates.status = updates.status;
      if (updates.scheduledAt !== undefined) firestoreUpdates.scheduledAt = updates.scheduledAt;
      if (updates.expiresAt !== undefined) firestoreUpdates.expiresAt = updates.expiresAt;
      await updateDoc(doc(db, 'jobs', jobId), sanitizeForFirestore(firestoreUpdates));
    } catch (err) {
      console.warn('Firestore updateJobSchedule notice:', err);
    }

    appendSchedulerLog({
      jobId: targetJob.id,
      jobTitle: targetJob.title,
      company: targetJob.company,
      action: 'STATUS_CHANGE',
      message: `Schedule updated (Status: ${updatedJob.status || 'published'}, Scheduled: ${updatedJob.scheduledAt || 'None'}, Expires: ${updatedJob.expiresAt || 'None'})`,
      status: 'success'
    });
    setSchedulerLogs(getStoredSchedulerLogs());

    const updated = jobs.map((j) => (j.id === jobId ? updatedJob : j));
    saveJobs(updated);
    return { success: true };
  };

  const clearSchedulerLogs = () => {
    localStorage.removeItem(LOCAL_STORAGE_LOGS_KEY);
    setSchedulerLogs([]);
  };

  const runSchedulerEvaluation = async (currentJobsList?: JobListing[]) => {
    const list = currentJobsList || jobs;
    const now = new Date();
    let hasChanges = false;
    let autoPublishedCount = 0;
    let autoExpiredCount = 0;

    const updatedList = await Promise.all(
      list.map(async (job) => {
        // 1. Check for scheduled jobs due for automatic publishing
        const isScheduled =
          job.status === 'scheduled' ||
          (!job.status && job.scheduledAt && new Date(job.scheduledAt).getTime() > (job.postedTimestamp || 0));

        if (isScheduled && job.scheduledAt) {
          const schedTime = new Date(job.scheduledAt).getTime();
          if (!isNaN(schedTime) && schedTime <= now.getTime()) {
            hasChanges = true;
            autoPublishedCount++;
            const formattedDate = now.toLocaleDateString('en-US', {
              month: 'short',
              day: 'numeric',
              year: 'numeric'
            });
            const formattedTime = now.toLocaleTimeString('en-US', {
              hour: '2-digit',
              minute: '2-digit',
              hour12: true
            });

            const publishedJob: JobListing = {
              ...job,
              status: 'published',
              postedAt: `${formattedDate} at ${formattedTime}`,
              postedDate: formattedDate,
              postedTime: formattedTime,
              postedTimestamp: now.getTime()
            };

            try {
              await updateDoc(doc(db, 'jobs', job.id), sanitizeForFirestore({
                status: 'published',
                postedAt: publishedJob.postedAt,
                postedDate: publishedJob.postedDate,
                postedTime: publishedJob.postedTime,
                postedTimestamp: publishedJob.postedTimestamp
              }));
            } catch (err) {
              console.warn('Firestore auto-publish notice:', err);
            }

            appendSchedulerLog({
              jobId: job.id,
              jobTitle: job.title,
              company: job.company,
              action: 'AUTO_PUBLISHED',
              message: `Listing flipped to LIVE automatically. Scheduled time reached: ${job.scheduledAt}.`,
              details: `Published at ${formattedDate} ${formattedTime}`,
              status: 'success'
            });

            return publishedJob;
          }
        }

        // 2. Check for live jobs that have passed their expiration date
        const isCurrentlyLive =
          (job.status === 'published' || !job.status) &&
          isJobLive(job, new Date(now.getTime() - 1000));

        if (isCurrentlyLive && job.expiresAt) {
          const expTime = new Date(job.expiresAt).getTime();
          if (!isNaN(expTime) && expTime <= now.getTime()) {
            hasChanges = true;
            autoExpiredCount++;

            const expiredJob: JobListing = {
              ...job,
              status: 'expired'
            };

            try {
              await updateDoc(doc(db, 'jobs', job.id), sanitizeForFirestore({
                status: 'expired'
              }));
            } catch (err) {
              console.warn('Firestore auto-expire notice:', err);
            }

            appendSchedulerLog({
              jobId: job.id,
              jobTitle: job.title,
              company: job.company,
              action: 'AUTO_EXPIRED',
              message: `Listing auto-expired and un-published (Threshold was ${job.expiresAt}).`,
              details: `Expired at ${now.toLocaleTimeString()}`,
              status: 'warning'
            });

            return expiredJob;
          }
        }

        return job;
      })
    );

    if (hasChanges) {
      saveJobs(updatedList);
      setSchedulerLogs(getStoredSchedulerLogs());
    }

    return { autoPublishedCount, autoExpiredCount };
  };

  // Run automated scheduler checks periodically
  useEffect(() => {
    runSchedulerEvaluation();

    const interval = setInterval(() => {
      runSchedulerEvaluation();
    }, 10000); // Check every 10 seconds

    return () => clearInterval(interval);
  }, [jobs]);

  const runSchedulerCheckNow = async () => {
    return await runSchedulerEvaluation();
  };

  const deleteJob = async (_jobId: string) => {
    console.warn('Job deletion is disabled: all postings are permanently preserved.');
    return { success: false, error: 'Job deletion is disabled: all postings are permanently preserved.' };
  };

  const applyToJob = async (applicationData: Omit<JobApplication, 'id' | 'appliedAt' | 'status'>) => {
    if (!auth.currentUser || !auth.currentUser.emailVerified || auth.currentUser.uid !== user?.id) {
      return { success: false, error: 'Sign in and verify your email before applying.' };
    }
    const newApp: JobApplication = {
      ...applicationData,
      id: `app-${Date.now()}`,
      appliedAt: new Date().toISOString().split('T')[0],
      status: 'pending'
    };

    try {
      await setDoc(doc(db, 'applications', newApp.id), sanitizeForFirestore(newApp), { merge: true });
    } catch (e) {
      console.warn('Firestore applyToJob failed:', e);
      return { success: false, error: 'Could not submit your application. Please try again.' };
    }

    const updated = [newApp, ...applications];
    saveApplications(updated);
    return { success: true };
  };

  const submitContact = async (data: { fullName: string; email: string; topic: string; message: string }) => {
    const contactMsg: ContactMessage = {
      id: `msg-${Date.now()}`,
      ...data,
      createdAt: new Date().toISOString()
    };
    try {
      await setDoc(doc(db, 'contact_messages', contactMsg.id), contactMsg);
    } catch (e) {
      console.warn('Firestore submitContact fallback:', e);
    }
    return { success: true };
  };

  const subscribeToAlerts = async (email: string, region: string) => {
    try {
      await setDoc(doc(db, 'subscribers', `sub-${Date.now()}`), {
        email,
        region,
        subscribedAt: new Date().toISOString()
      });
    } catch (e) {
      console.warn('Firestore subscribe fallback:', e);
    }
    return { success: true };
  };

  const loginAsDemo = (_type: 'designer' | 'employer') => {};
  return (
    <AuthContext.Provider
      value={{
        user,
        isAuthenticated: !!user,
        isLoading,
        jobs,
        designers,
        applications,
        verificationCodeSent,
        lastVerificationCode,
        lastVerificationToken,
        lastSmsCode,
        login,
        loginWithGoogle,
        loginWithLinkedIn,
        loginWithPhone,
        verifyPhoneLoginOtp,
        register,
        logout,
        sendVerificationEmail,
        confirmEmailVerification,
        checkEmailVerificationStatus,
        sendPhoneVerificationSms,
        confirmPhoneVerification,
        sendPasswordReset,
        updateProfile,
        addPortfolioProject,
        deletePortfolioProject,
        postJob,
        deleteJob,
        updateJobSchedule,
        publishJobNow,
        expireJobNow,
        runSchedulerCheckNow,
        clearSchedulerLogs,
        schedulerLogs,
        applyToJob,
        submitContact,
        subscribeToAlerts,
        loginAsDemo
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
