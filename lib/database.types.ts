export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.17"
  }
  public: {
    Tables: {
      _academy_view_grant_backup: {
        Row: {
          role_id: number
        }
        Insert: {
          role_id: number
        }
        Update: {
          role_id?: number
        }
        Relationships: []
      }
      academy_course_instructors: {
        Row: {
          assigned_by: number | null
          course_id: string
          created_at: string
          id: number
          user_id: number
        }
        Insert: {
          assigned_by?: number | null
          course_id: string
          created_at?: string
          id?: never
          user_id: number
        }
        Update: {
          assigned_by?: number | null
          course_id?: string
          created_at?: string
          id?: never
          user_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "academy_course_instructors_assigned_by_fkey"
            columns: ["assigned_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "academy_course_instructors_course_id_fkey"
            columns: ["course_id"]
            isOneToOne: false
            referencedRelation: "academy_courses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "academy_course_instructors_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      academy_course_requirements: {
        Row: {
          certification_id: number | null
          course_id: string
          created_at: string
          id: string
          kind: string
          organization_id: string
          specialisation_id: number | null
          tenure_days: number | null
        }
        Insert: {
          certification_id?: number | null
          course_id: string
          created_at?: string
          id?: string
          kind: string
          organization_id: string
          specialisation_id?: number | null
          tenure_days?: number | null
        }
        Update: {
          certification_id?: number | null
          course_id?: string
          created_at?: string
          id?: string
          kind?: string
          organization_id?: string
          specialisation_id?: number | null
          tenure_days?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "academy_course_requirements_certification_fkey"
            columns: ["organization_id", "certification_id"]
            isOneToOne: false
            referencedRelation: "certifications"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "academy_course_requirements_course_fkey"
            columns: ["organization_id", "course_id"]
            isOneToOne: false
            referencedRelation: "academy_courses"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "academy_course_requirements_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "academy_course_requirements_specialisation_fkey"
            columns: ["organization_id", "specialisation_id"]
            isOneToOne: false
            referencedRelation: "specialization_tags"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      academy_course_reviews: {
        Row: {
          course_id: string
          created_at: string
          decision: string
          id: number
          note: string | null
          organization_id: string
          reviewed_by: number
        }
        Insert: {
          course_id: string
          created_at?: string
          decision: string
          id?: number
          note?: string | null
          organization_id: string
          reviewed_by: number
        }
        Update: {
          course_id?: string
          created_at?: string
          decision?: string
          id?: number
          note?: string | null
          organization_id?: string
          reviewed_by?: number
        }
        Relationships: [
          {
            foreignKeyName: "academy_course_reviews_course_id_fkey"
            columns: ["course_id"]
            isOneToOne: false
            referencedRelation: "academy_courses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "academy_course_reviews_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "academy_course_reviews_reviewed_by_fkey"
            columns: ["reviewed_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      academy_course_watches: {
        Row: {
          course_id: string
          created_at: string
          id: string
          organization_id: string
          session_id: string | null
          user_id: number
        }
        Insert: {
          course_id: string
          created_at?: string
          id?: string
          organization_id: string
          session_id?: string | null
          user_id: number
        }
        Update: {
          course_id?: string
          created_at?: string
          id?: string
          organization_id?: string
          session_id?: string | null
          user_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "academy_course_watches_course_fkey"
            columns: ["organization_id", "course_id"]
            isOneToOne: false
            referencedRelation: "academy_courses"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "academy_course_watches_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "academy_course_watches_session_fkey"
            columns: ["organization_id", "session_id"]
            isOneToOne: false
            referencedRelation: "academy_sessions"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "academy_course_watches_user_fkey"
            columns: ["organization_id", "user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      academy_courses: {
        Row: {
          access: string
          approved_by: number | null
          certification_id: number | null
          created_at: string
          created_by: number
          delivery: string
          description: string | null
          icon: string | null
          id: string
          image_url: string | null
          min_rank_id: number | null
          organization_id: string
          published_at: string | null
          sort_order: number
          status: string
          title: string
          unit_id: number | null
          updated_at: string
        }
        Insert: {
          access?: string
          approved_by?: number | null
          certification_id?: number | null
          created_at?: string
          created_by: number
          delivery?: string
          description?: string | null
          icon?: string | null
          id?: string
          image_url?: string | null
          min_rank_id?: number | null
          organization_id: string
          published_at?: string | null
          sort_order?: number
          status?: string
          title: string
          unit_id?: number | null
          updated_at?: string
        }
        Update: {
          access?: string
          approved_by?: number | null
          certification_id?: number | null
          created_at?: string
          created_by?: number
          delivery?: string
          description?: string | null
          icon?: string | null
          id?: string
          image_url?: string | null
          min_rank_id?: number | null
          organization_id?: string
          published_at?: string | null
          sort_order?: number
          status?: string
          title?: string
          unit_id?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "academy_courses_approved_by_fkey"
            columns: ["approved_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "academy_courses_certification_id_fkey"
            columns: ["certification_id"]
            isOneToOne: false
            referencedRelation: "certifications"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "academy_courses_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "academy_courses_min_rank_id_fkey"
            columns: ["organization_id", "min_rank_id"]
            isOneToOne: false
            referencedRelation: "ranks"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "academy_courses_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "academy_courses_unit_id_fkey"
            columns: ["organization_id", "unit_id"]
            isOneToOne: false
            referencedRelation: "units"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      academy_enrollment_requests: {
        Row: {
          created_at: string
          decided_at: string | null
          decided_by: number | null
          decision_reason: string | null
          id: string
          message: string | null
          organization_id: string
          session_id: string
          status: string
          student_id: number
        }
        Insert: {
          created_at?: string
          decided_at?: string | null
          decided_by?: number | null
          decision_reason?: string | null
          id?: string
          message?: string | null
          organization_id: string
          session_id: string
          status?: string
          student_id: number
        }
        Update: {
          created_at?: string
          decided_at?: string | null
          decided_by?: number | null
          decision_reason?: string | null
          id?: string
          message?: string | null
          organization_id?: string
          session_id?: string
          status?: string
          student_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "academy_enrollment_requests_decided_by_fkey"
            columns: ["decided_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "academy_enrollment_requests_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "academy_enrollment_requests_session_id_fkey"
            columns: ["session_id"]
            isOneToOne: false
            referencedRelation: "academy_sessions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "academy_enrollment_requests_student_id_fkey"
            columns: ["student_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      academy_enrollments: {
        Row: {
          assigned_by: number | null
          attendance: string | null
          attendance_at: string | null
          attendance_by: number | null
          awarded_at: string | null
          awarded_by: number | null
          certified_by: number | null
          completed_at: string | null
          enrolled_at: string
          id: string
          organization_id: string
          present_minutes: number | null
          recommended_at: string | null
          recommended_by: number | null
          rsvp: string | null
          rsvp_at: string | null
          session_id: string
          source: string
          status: string
          student_id: number
        }
        Insert: {
          assigned_by?: number | null
          attendance?: string | null
          attendance_at?: string | null
          attendance_by?: number | null
          awarded_at?: string | null
          awarded_by?: number | null
          certified_by?: number | null
          completed_at?: string | null
          enrolled_at?: string
          id?: string
          organization_id: string
          present_minutes?: number | null
          recommended_at?: string | null
          recommended_by?: number | null
          rsvp?: string | null
          rsvp_at?: string | null
          session_id: string
          source?: string
          status?: string
          student_id: number
        }
        Update: {
          assigned_by?: number | null
          attendance?: string | null
          attendance_at?: string | null
          attendance_by?: number | null
          awarded_at?: string | null
          awarded_by?: number | null
          certified_by?: number | null
          completed_at?: string | null
          enrolled_at?: string
          id?: string
          organization_id?: string
          present_minutes?: number | null
          recommended_at?: string | null
          recommended_by?: number | null
          rsvp?: string | null
          rsvp_at?: string | null
          session_id?: string
          source?: string
          status?: string
          student_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "academy_enrollments_assigned_by_fkey"
            columns: ["assigned_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "academy_enrollments_attendance_by_fkey"
            columns: ["organization_id", "attendance_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "academy_enrollments_awarded_by_fkey"
            columns: ["organization_id", "awarded_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "academy_enrollments_certified_by_fkey"
            columns: ["certified_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "academy_enrollments_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "academy_enrollments_recommended_by_fkey"
            columns: ["recommended_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "academy_enrollments_session_id_fkey"
            columns: ["session_id"]
            isOneToOne: false
            referencedRelation: "academy_sessions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "academy_enrollments_student_id_fkey"
            columns: ["student_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      academy_lesson_notes: {
        Row: {
          body: string
          id: string
          lesson_id: number
          organization_id: string
          updated_at: string
          user_id: number
        }
        Insert: {
          body: string
          id?: string
          lesson_id: number
          organization_id: string
          updated_at?: string
          user_id: number
        }
        Update: {
          body?: string
          id?: string
          lesson_id?: number
          organization_id?: string
          updated_at?: string
          user_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "academy_lesson_notes_lesson_fkey"
            columns: ["lesson_id"]
            isOneToOne: false
            referencedRelation: "academy_lessons"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "academy_lesson_notes_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "academy_lesson_notes_user_fkey"
            columns: ["organization_id", "user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      academy_lesson_outcomes: {
        Row: {
          created_at: string
          id: string
          lesson_id: number
          organization_id: string
          outcome_id: number
        }
        Insert: {
          created_at?: string
          id?: string
          lesson_id: number
          organization_id: string
          outcome_id: number
        }
        Update: {
          created_at?: string
          id?: string
          lesson_id?: number
          organization_id?: string
          outcome_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "academy_lesson_outcomes_lesson_fkey"
            columns: ["lesson_id"]
            isOneToOne: false
            referencedRelation: "academy_lessons"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "academy_lesson_outcomes_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "academy_lesson_outcomes_outcome_fkey"
            columns: ["outcome_id"]
            isOneToOne: false
            referencedRelation: "academy_outcomes"
            referencedColumns: ["id"]
          },
        ]
      }
      academy_lesson_progress: {
        Row: {
          completed_at: string
          completed_by: number
          enrollment_id: string
          id: number
          lesson_id: number
        }
        Insert: {
          completed_at?: string
          completed_by: number
          enrollment_id: string
          id?: never
          lesson_id: number
        }
        Update: {
          completed_at?: string
          completed_by?: number
          enrollment_id?: string
          id?: never
          lesson_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "academy_lesson_progress_completed_by_fkey"
            columns: ["completed_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "academy_lesson_progress_enrollment_id_fkey"
            columns: ["enrollment_id"]
            isOneToOne: false
            referencedRelation: "academy_enrollments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "academy_lesson_progress_lesson_id_fkey"
            columns: ["lesson_id"]
            isOneToOne: false
            referencedRelation: "academy_lessons"
            referencedColumns: ["id"]
          },
        ]
      }
      academy_lessons: {
        Row: {
          content: string | null
          created_at: string
          estimated_minutes: number | null
          id: number
          module_id: number
          sort_order: number
          title: string
          video_url: string | null
        }
        Insert: {
          content?: string | null
          created_at?: string
          estimated_minutes?: number | null
          id?: never
          module_id: number
          sort_order?: number
          title: string
          video_url?: string | null
        }
        Update: {
          content?: string | null
          created_at?: string
          estimated_minutes?: number | null
          id?: never
          module_id?: number
          sort_order?: number
          title?: string
          video_url?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "academy_lessons_module_id_fkey"
            columns: ["module_id"]
            isOneToOne: false
            referencedRelation: "academy_modules"
            referencedColumns: ["id"]
          },
        ]
      }
      academy_modules: {
        Row: {
          course_id: string
          created_at: string
          description: string | null
          id: number
          sort_order: number
          title: string
        }
        Insert: {
          course_id: string
          created_at?: string
          description?: string | null
          id?: never
          sort_order?: number
          title: string
        }
        Update: {
          course_id?: string
          created_at?: string
          description?: string | null
          id?: never
          sort_order?: number
          title?: string
        }
        Relationships: [
          {
            foreignKeyName: "academy_modules_course_id_fkey"
            columns: ["course_id"]
            isOneToOne: false
            referencedRelation: "academy_courses"
            referencedColumns: ["id"]
          },
        ]
      }
      academy_outcome_results: {
        Row: {
          assessed_at: string
          assessed_by: number
          enrollment_id: string
          id: number
          note: string | null
          outcome_id: number
          verdict: string
        }
        Insert: {
          assessed_at?: string
          assessed_by: number
          enrollment_id: string
          id?: never
          note?: string | null
          outcome_id: number
          verdict?: string
        }
        Update: {
          assessed_at?: string
          assessed_by?: number
          enrollment_id?: string
          id?: never
          note?: string | null
          outcome_id?: number
          verdict?: string
        }
        Relationships: [
          {
            foreignKeyName: "academy_outcome_results_assessed_by_fkey"
            columns: ["assessed_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "academy_outcome_results_enrollment_id_fkey"
            columns: ["enrollment_id"]
            isOneToOne: false
            referencedRelation: "academy_enrollments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "academy_outcome_results_outcome_id_fkey"
            columns: ["outcome_id"]
            isOneToOne: false
            referencedRelation: "academy_outcomes"
            referencedColumns: ["id"]
          },
        ]
      }
      academy_outcomes: {
        Row: {
          course_id: string
          created_at: string
          description: string | null
          id: number
          required: boolean
          sort_order: number
          title: string
        }
        Insert: {
          course_id: string
          created_at?: string
          description?: string | null
          id?: never
          required?: boolean
          sort_order?: number
          title: string
        }
        Update: {
          course_id?: string
          created_at?: string
          description?: string | null
          id?: never
          required?: boolean
          sort_order?: number
          title?: string
        }
        Relationships: [
          {
            foreignKeyName: "academy_outcomes_course_id_fkey"
            columns: ["course_id"]
            isOneToOne: false
            referencedRelation: "academy_courses"
            referencedColumns: ["id"]
          },
        ]
      }
      academy_session_instructors: {
        Row: {
          assigned_by: number | null
          created_at: string
          id: number
          session_id: string
          user_id: number
        }
        Insert: {
          assigned_by?: number | null
          created_at?: string
          id?: never
          session_id: string
          user_id: number
        }
        Update: {
          assigned_by?: number | null
          created_at?: string
          id?: never
          session_id?: string
          user_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "academy_session_instructors_assigned_by_fkey"
            columns: ["assigned_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "academy_session_instructors_session_id_fkey"
            columns: ["session_id"]
            isOneToOne: false
            referencedRelation: "academy_sessions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "academy_session_instructors_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      academy_sessions: {
        Row: {
          capacity: number | null
          course_id: string
          created_at: string
          created_by: number
          ends_at: string | null
          enrollment_open: boolean
          id: string
          is_implicit: boolean
          location: string | null
          nudged_at: string | null
          organization_id: string
          reminded_at: string | null
          starts_at: string | null
          status: string
          title: string
          updated_at: string
        }
        Insert: {
          capacity?: number | null
          course_id: string
          created_at?: string
          created_by: number
          ends_at?: string | null
          enrollment_open?: boolean
          id?: string
          is_implicit?: boolean
          location?: string | null
          nudged_at?: string | null
          organization_id: string
          reminded_at?: string | null
          starts_at?: string | null
          status?: string
          title: string
          updated_at?: string
        }
        Update: {
          capacity?: number | null
          course_id?: string
          created_at?: string
          created_by?: number
          ends_at?: string | null
          enrollment_open?: boolean
          id?: string
          is_implicit?: boolean
          location?: string | null
          nudged_at?: string | null
          organization_id?: string
          reminded_at?: string | null
          starts_at?: string | null
          status?: string
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "academy_sessions_course_id_fkey"
            columns: ["course_id"]
            isOneToOne: false
            referencedRelation: "academy_courses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "academy_sessions_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "academy_sessions_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      access_asks: {
        Row: {
          ask_key: string
          closed_at: string | null
          created_at: string
          decided_by: number | null
          decline_words: string | null
          id: string
          member_id: number
          organization_id: string
          reason: string
          status: string
        }
        Insert: {
          ask_key: string
          closed_at?: string | null
          created_at?: string
          decided_by?: number | null
          decline_words?: string | null
          id?: string
          member_id: number
          organization_id: string
          reason: string
          status?: string
        }
        Update: {
          ask_key?: string
          closed_at?: string | null
          created_at?: string
          decided_by?: number | null
          decline_words?: string | null
          id?: string
          member_id?: number
          organization_id?: string
          reason?: string
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "access_asks_member_fkey"
            columns: ["organization_id", "member_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "access_asks_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      alliance_member_lines: {
        Row: {
          alliance_id: string | null
          line: string
          organization_id: string
          partner_org_id: string
          set_at: string
          set_by: number | null
        }
        Insert: {
          alliance_id?: string | null
          line: string
          organization_id: string
          partner_org_id: string
          set_at?: string
          set_by?: number | null
        }
        Update: {
          alliance_id?: string | null
          line?: string
          organization_id?: string
          partner_org_id?: string
          set_at?: string
          set_by?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "alliance_member_lines_alliance_fkey"
            columns: ["alliance_id"]
            isOneToOne: false
            referencedRelation: "org_alliances"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "alliance_member_lines_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "alliance_member_lines_set_by_fkey"
            columns: ["organization_id", "set_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      alliance_partner_clients: {
        Row: {
          marked_at: string
          marked_by: number | null
          organization_id: string
          partner_org_id: string
          user_id: number
        }
        Insert: {
          marked_at?: string
          marked_by?: number | null
          organization_id: string
          partner_org_id: string
          user_id: number
        }
        Update: {
          marked_at?: string
          marked_by?: number | null
          organization_id?: string
          partner_org_id?: string
          user_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "alliance_partner_clients_marked_by_fkey"
            columns: ["organization_id", "marked_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "alliance_partner_clients_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "alliance_partner_clients_user_fkey"
            columns: ["organization_id", "user_id"]
            isOneToOne: true
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      alliance_peer_notes: {
        Row: {
          body: string
          created_at: string
          id: number
          organization_id: string
          peer_id: string
          user_id: number | null
        }
        Insert: {
          body: string
          created_at?: string
          id?: number
          organization_id?: string
          peer_id: string
          user_id?: number | null
        }
        Update: {
          body?: string
          created_at?: string
          id?: number
          organization_id?: string
          peer_id?: string
          user_id?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "alliance_peer_notes_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "alliance_peer_notes_peer_id_fkey"
            columns: ["peer_id"]
            isOneToOne: false
            referencedRelation: "alliance_peers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "alliance_peer_notes_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      alliance_peers: {
        Row: {
          ask_message: string | null
          asked_by_us: boolean | null
          base_url: string
          channels: Json
          created_at: string
          ended_why: string | null
          entered_peer_code_enc: string | null
          entered_peer_code_expires: string | null
          handshake_expires: string | null
          handshake_nonce: string | null
          heard_version: number
          held_at: string | null
          held_why: string | null
          id: string
          inbound_key_id: string | null
          inbound_max_clearance: number
          intel_markers_missing: string[]
          intel_synced_at: string | null
          is_local_initiator: boolean | null
          label: string
          last_contact_at: string | null
          links: Json
          list_hash: string | null
          list_made_at: string | null
          ops_synced_at: string | null
          organization_id: string
          outbound_key_enc: string | null
          outbound_max_clearance: number
          pairing_state: string
          peer_blurb: string | null
          peer_icon_url: string | null
          peer_org_name: string | null
          peer_org_tag: string | null
          profile_fetched_at: string | null
          revoked_at: string | null
          share_hash: string | null
          share_version: number
          status: Database["public"]["Enums"]["alliance_status"]
          sync_alert: string | null
          sync_failures: number
          sync_health: string
          sync_last_ok_at: string | null
          sync_next_attempt_at: string | null
          their_hash: string | null
          their_list: Json | null
          their_list_open: boolean
          their_share: Json | null
          their_version: number
          type: Database["public"]["Enums"]["alliance_type"]
          updated_at: string
          via: string
        }
        Insert: {
          ask_message?: string | null
          asked_by_us?: boolean | null
          base_url: string
          channels?: Json
          created_at?: string
          ended_why?: string | null
          entered_peer_code_enc?: string | null
          entered_peer_code_expires?: string | null
          handshake_expires?: string | null
          handshake_nonce?: string | null
          heard_version?: number
          held_at?: string | null
          held_why?: string | null
          id?: string
          inbound_key_id?: string | null
          inbound_max_clearance?: number
          intel_markers_missing?: string[]
          intel_synced_at?: string | null
          is_local_initiator?: boolean | null
          label: string
          last_contact_at?: string | null
          links?: Json
          list_hash?: string | null
          list_made_at?: string | null
          ops_synced_at?: string | null
          organization_id?: string
          outbound_key_enc?: string | null
          outbound_max_clearance?: number
          pairing_state?: string
          peer_blurb?: string | null
          peer_icon_url?: string | null
          peer_org_name?: string | null
          peer_org_tag?: string | null
          profile_fetched_at?: string | null
          revoked_at?: string | null
          share_hash?: string | null
          share_version?: number
          status?: Database["public"]["Enums"]["alliance_status"]
          sync_alert?: string | null
          sync_failures?: number
          sync_health?: string
          sync_last_ok_at?: string | null
          sync_next_attempt_at?: string | null
          their_hash?: string | null
          their_list?: Json | null
          their_list_open?: boolean
          their_share?: Json | null
          their_version?: number
          type?: Database["public"]["Enums"]["alliance_type"]
          updated_at?: string
          via?: string
        }
        Update: {
          ask_message?: string | null
          asked_by_us?: boolean | null
          base_url?: string
          channels?: Json
          created_at?: string
          ended_why?: string | null
          entered_peer_code_enc?: string | null
          entered_peer_code_expires?: string | null
          handshake_expires?: string | null
          handshake_nonce?: string | null
          heard_version?: number
          held_at?: string | null
          held_why?: string | null
          id?: string
          inbound_key_id?: string | null
          inbound_max_clearance?: number
          intel_markers_missing?: string[]
          intel_synced_at?: string | null
          is_local_initiator?: boolean | null
          label?: string
          last_contact_at?: string | null
          links?: Json
          list_hash?: string | null
          list_made_at?: string | null
          ops_synced_at?: string | null
          organization_id?: string
          outbound_key_enc?: string | null
          outbound_max_clearance?: number
          pairing_state?: string
          peer_blurb?: string | null
          peer_icon_url?: string | null
          peer_org_name?: string | null
          peer_org_tag?: string | null
          profile_fetched_at?: string | null
          revoked_at?: string | null
          share_hash?: string | null
          share_version?: number
          status?: Database["public"]["Enums"]["alliance_status"]
          sync_alert?: string | null
          sync_failures?: number
          sync_health?: string
          sync_last_ok_at?: string | null
          sync_next_attempt_at?: string | null
          their_hash?: string | null
          their_list?: Json | null
          their_list_open?: boolean
          their_share?: Json | null
          their_version?: number
          type?: Database["public"]["Enums"]["alliance_type"]
          updated_at?: string
          via?: string
        }
        Relationships: [
          {
            foreignKeyName: "alliance_peers_inbound_key_id_fkey"
            columns: ["inbound_key_id"]
            isOneToOne: false
            referencedRelation: "api_keys"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "alliance_peers_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      alliance_records_deleted: {
        Row: {
          organization_id: string
          partner_id: string
          record: string
        }
        Insert: {
          organization_id?: string
          partner_id: string
          record: string
        }
        Update: {
          organization_id?: string
          partner_id?: string
          record?: string
        }
        Relationships: [
          {
            foreignKeyName: "alliance_records_deleted_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "alliance_records_deleted_partner_id_fkey"
            columns: ["partner_id"]
            isOneToOne: false
            referencedRelation: "trusted_intel_feeds"
            referencedColumns: ["id"]
          },
        ]
      }
      alliance_share_ledger: {
        Row: {
          alliance_id: string | null
          api_key_id: string | null
          at: string
          id: number
          level: number
          organization_id: string
          outcome: string
          partner_org_id: string
          reason: string | null
          record_id: string
          record_kind: string
        }
        Insert: {
          alliance_id?: string | null
          api_key_id?: string | null
          at?: string
          id?: never
          level: number
          organization_id: string
          outcome: string
          partner_org_id: string
          reason?: string | null
          record_id: string
          record_kind: string
        }
        Update: {
          alliance_id?: string | null
          api_key_id?: string | null
          at?: string
          id?: never
          level?: number
          organization_id?: string
          outcome?: string
          partner_org_id?: string
          reason?: string | null
          record_id?: string
          record_kind?: string
        }
        Relationships: [
          {
            foreignKeyName: "alliance_share_ledger_alliance_fkey"
            columns: ["alliance_id"]
            isOneToOne: false
            referencedRelation: "org_alliances"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "alliance_share_ledger_api_key_fkey"
            columns: ["organization_id", "api_key_id"]
            isOneToOne: false
            referencedRelation: "api_keys"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "alliance_share_ledger_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      alliance_shared_certifications: {
        Row: {
          certification_id: number
          created_at: string
          organization_id: string
        }
        Insert: {
          certification_id: number
          created_at?: string
          organization_id: string
        }
        Update: {
          certification_id?: number
          created_at?: string
          organization_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "alliance_shared_certifications_certification_fkey"
            columns: ["organization_id", "certification_id"]
            isOneToOne: true
            referencedRelation: "certifications"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "alliance_shared_certifications_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      alliance_sharing: {
        Row: {
          alliance_id: string | null
          ceiling: number
          created_at: string
          id: string
          inherited: boolean
          organization_id: string
          partner_org_id: string
          report_words: string[]
          send_advisories: boolean
          send_bulletins: boolean
          send_places: boolean
          send_reports: boolean
          signed_at: string | null
          signed_by: number | null
          state: string
          updated_at: string
          withdrawn_at: string | null
        }
        Insert: {
          alliance_id?: string | null
          ceiling?: number
          created_at?: string
          id?: string
          inherited?: boolean
          organization_id: string
          partner_org_id: string
          report_words?: string[]
          send_advisories?: boolean
          send_bulletins?: boolean
          send_places?: boolean
          send_reports?: boolean
          signed_at?: string | null
          signed_by?: number | null
          state?: string
          updated_at?: string
          withdrawn_at?: string | null
        }
        Update: {
          alliance_id?: string | null
          ceiling?: number
          created_at?: string
          id?: string
          inherited?: boolean
          organization_id?: string
          partner_org_id?: string
          report_words?: string[]
          send_advisories?: boolean
          send_bulletins?: boolean
          send_places?: boolean
          send_reports?: boolean
          signed_at?: string | null
          signed_by?: number | null
          state?: string
          updated_at?: string
          withdrawn_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "alliance_sharing_alliance_fkey"
            columns: ["alliance_id"]
            isOneToOne: false
            referencedRelation: "org_alliances"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "alliance_sharing_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "alliance_sharing_signed_by_fkey"
            columns: ["organization_id", "signed_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      alliance_term_pages: {
        Row: {
          created_at: string
          organization_id: string
          page_id: string
          term_id: string
        }
        Insert: {
          created_at?: string
          organization_id: string
          page_id: string
          term_id: string
        }
        Update: {
          created_at?: string
          organization_id?: string
          page_id?: string
          term_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "alliance_term_pages_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "alliance_term_pages_page_fkey"
            columns: ["organization_id", "page_id"]
            isOneToOne: false
            referencedRelation: "wiki_pages"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "alliance_term_pages_term_fkey"
            columns: ["organization_id", "term_id"]
            isOneToOne: false
            referencedRelation: "alliance_terms"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      alliance_term_stockrooms: {
        Row: {
          created_at: string
          location_id: number
          organization_id: string
          term_id: string
        }
        Insert: {
          created_at?: string
          location_id: number
          organization_id: string
          term_id: string
        }
        Update: {
          created_at?: string
          location_id?: number
          organization_id?: string
          term_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "alliance_term_stockrooms_location_fkey"
            columns: ["organization_id", "location_id"]
            isOneToOne: false
            referencedRelation: "quartermaster_locations"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "alliance_term_stockrooms_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "alliance_term_stockrooms_term_fkey"
            columns: ["organization_id", "term_id"]
            isOneToOne: false
            referencedRelation: "alliance_terms"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      alliance_terms: {
        Row: {
          alliance_id: string
          body: string | null
          ceiling: number | null
          decided_at: string | null
          dropped_at: string | null
          dropped_by_org: string | null
          id: string
          inherited: boolean
          kind: string
          organization_id: string
          partner_org_id: string
          proposed_at: string
          proposed_by: number | null
          state: string
        }
        Insert: {
          alliance_id: string
          body?: string | null
          ceiling?: number | null
          decided_at?: string | null
          dropped_at?: string | null
          dropped_by_org?: string | null
          id?: string
          inherited?: boolean
          kind: string
          organization_id: string
          partner_org_id: string
          proposed_at?: string
          proposed_by?: number | null
          state?: string
        }
        Update: {
          alliance_id?: string
          body?: string | null
          ceiling?: number | null
          decided_at?: string | null
          dropped_at?: string | null
          dropped_by_org?: string | null
          id?: string
          inherited?: boolean
          kind?: string
          organization_id?: string
          partner_org_id?: string
          proposed_at?: string
          proposed_by?: number | null
          state?: string
        }
        Relationships: [
          {
            foreignKeyName: "alliance_terms_alliance_fkey"
            columns: ["alliance_id"]
            isOneToOne: false
            referencedRelation: "org_alliances"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "alliance_terms_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "alliance_terms_proposed_by_fkey"
            columns: ["organization_id", "proposed_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      announcements: {
        Row: {
          audience: string[]
          author: string
          body: string
          expiry_date: string | null
          id: string
          organization_id: string
          publish_date: string
          title: string
          type: Database["public"]["Enums"]["announcement_type"]
        }
        Insert: {
          audience: string[]
          author: string
          body: string
          expiry_date?: string | null
          id?: string
          organization_id: string
          publish_date?: string
          title: string
          type: Database["public"]["Enums"]["announcement_type"]
        }
        Update: {
          audience?: string[]
          author?: string
          body?: string
          expiry_date?: string | null
          id?: string
          organization_id?: string
          publish_date?: string
          title?: string
          type?: Database["public"]["Enums"]["announcement_type"]
        }
        Relationships: [
          {
            foreignKeyName: "announcements_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      api_keys: {
        Row: {
          alliance_id: string | null
          created_at: string
          created_by: number | null
          expires_at: string | null
          id: string
          key_hash: string
          label: string
          last_used_at: string | null
          organization_id: string
          revoked_at: string | null
          revoked_by: number | null
          revoked_reason: string | null
          scopes: string[]
        }
        Insert: {
          alliance_id?: string | null
          created_at?: string
          created_by?: number | null
          expires_at?: string | null
          id?: string
          key_hash: string
          label: string
          last_used_at?: string | null
          organization_id: string
          revoked_at?: string | null
          revoked_by?: number | null
          revoked_reason?: string | null
          scopes?: string[]
        }
        Update: {
          alliance_id?: string | null
          created_at?: string
          created_by?: number | null
          expires_at?: string | null
          id?: string
          key_hash?: string
          label?: string
          last_used_at?: string | null
          organization_id?: string
          revoked_at?: string | null
          revoked_by?: number | null
          revoked_reason?: string | null
          scopes?: string[]
        }
        Relationships: [
          {
            foreignKeyName: "api_keys_alliance_fkey"
            columns: ["alliance_id"]
            isOneToOne: false
            referencedRelation: "org_alliances"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "api_keys_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "api_keys_org_created_by_fkey"
            columns: ["organization_id", "created_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "api_keys_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "api_keys_revoked_by_fkey"
            columns: ["revoked_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      blueprint_materials: {
        Row: {
          blueprint_id: number
          id: number
          organization_id: string
          platform_commodity_id: number | null
          qm_catalog_id: number | null
          quantity: number
          sort_order: number
        }
        Insert: {
          blueprint_id: number
          id?: never
          organization_id: string
          platform_commodity_id?: number | null
          qm_catalog_id?: number | null
          quantity: number
          sort_order?: number
        }
        Update: {
          blueprint_id?: number
          id?: never
          organization_id?: string
          platform_commodity_id?: number | null
          qm_catalog_id?: number | null
          quantity?: number
          sort_order?: number
        }
        Relationships: [
          {
            foreignKeyName: "blueprint_materials_blueprint_fkey"
            columns: ["organization_id", "blueprint_id"]
            isOneToOne: false
            referencedRelation: "blueprints"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "blueprint_materials_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "blueprint_materials_platform_commodity_fkey"
            columns: ["platform_commodity_id"]
            isOneToOne: false
            referencedRelation: "warehouse_platform_commodities"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "blueprint_materials_qm_catalog_fkey"
            columns: ["qm_catalog_id"]
            isOneToOne: false
            referencedRelation: "quartermaster_catalog"
            referencedColumns: ["id"]
          },
        ]
      }
      blueprint_requests: {
        Row: {
          blueprint_id: number | null
          cancel_reason: string | null
          cancelled_at: string | null
          claimed_at: string | null
          completed_at: string | null
          crafter_id: number | null
          created_at: string
          delivered_at: string | null
          id: number
          item_name: string
          marketplace_contract_id: string | null
          marketplace_stage_id: number | null
          materials_note: string | null
          offer_price_uec: number | null
          organization_id: string
          qm_catalog_id: number | null
          quantity: number
          ready_at: string | null
          requester_id: number
          status: string
          updated_at: string
        }
        Insert: {
          blueprint_id?: number | null
          cancel_reason?: string | null
          cancelled_at?: string | null
          claimed_at?: string | null
          completed_at?: string | null
          crafter_id?: number | null
          created_at?: string
          delivered_at?: string | null
          id?: never
          item_name: string
          marketplace_contract_id?: string | null
          marketplace_stage_id?: number | null
          materials_note?: string | null
          offer_price_uec?: number | null
          organization_id: string
          qm_catalog_id?: number | null
          quantity?: number
          ready_at?: string | null
          requester_id: number
          status?: string
          updated_at?: string
        }
        Update: {
          blueprint_id?: number | null
          cancel_reason?: string | null
          cancelled_at?: string | null
          claimed_at?: string | null
          completed_at?: string | null
          crafter_id?: number | null
          created_at?: string
          delivered_at?: string | null
          id?: never
          item_name?: string
          marketplace_contract_id?: string | null
          marketplace_stage_id?: number | null
          materials_note?: string | null
          offer_price_uec?: number | null
          organization_id?: string
          qm_catalog_id?: number | null
          quantity?: number
          ready_at?: string | null
          requester_id?: number
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "blueprint_requests_blueprint_id_fkey"
            columns: ["blueprint_id"]
            isOneToOne: false
            referencedRelation: "blueprints"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "blueprint_requests_crafter_id_fkey"
            columns: ["crafter_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "blueprint_requests_marketplace_contract_fkey"
            columns: ["marketplace_contract_id"]
            isOneToOne: false
            referencedRelation: "marketplace_contracts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "blueprint_requests_marketplace_stage_fkey"
            columns: ["marketplace_stage_id"]
            isOneToOne: false
            referencedRelation: "marketplace_contract_milestones"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "blueprint_requests_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "blueprint_requests_qm_catalog_id_fkey"
            columns: ["qm_catalog_id"]
            isOneToOne: false
            referencedRelation: "quartermaster_catalog"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "blueprint_requests_requester_id_fkey"
            columns: ["requester_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      blueprints: {
        Row: {
          category: string | null
          created_at: string
          id: number
          item_name: string
          notes: string | null
          offers_crafting: boolean
          organization_id: string
          owner_id: number
          qm_catalog_id: number | null
          reference_url: string | null
          updated_at: string
        }
        Insert: {
          category?: string | null
          created_at?: string
          id?: never
          item_name: string
          notes?: string | null
          offers_crafting?: boolean
          organization_id: string
          owner_id: number
          qm_catalog_id?: number | null
          reference_url?: string | null
          updated_at?: string
        }
        Update: {
          category?: string | null
          created_at?: string
          id?: never
          item_name?: string
          notes?: string | null
          offers_crafting?: boolean
          organization_id?: string
          owner_id?: number
          qm_catalog_id?: number | null
          reference_url?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "blueprints_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "blueprints_owner_id_fkey"
            columns: ["owner_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "blueprints_qm_catalog_id_fkey"
            columns: ["qm_catalog_id"]
            isOneToOne: false
            referencedRelation: "quartermaster_catalog"
            referencedColumns: ["id"]
          },
        ]
      }
      bot_interaction_claims: {
        Row: {
          claimed_at: string
          interaction_id: string
          organization_id: string
        }
        Insert: {
          claimed_at?: string
          interaction_id: string
          organization_id: string
        }
        Update: {
          claimed_at?: string
          interaction_id?: string
          organization_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "bot_interaction_claims_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      certifications: {
        Row: {
          description: string | null
          icon: string | null
          id: number
          image_url: string | null
          name: string
          organization_id: string
          refresh_months: number | null
          refresh_set_at: string | null
        }
        Insert: {
          description?: string | null
          icon?: string | null
          id?: number
          image_url?: string | null
          name: string
          organization_id: string
          refresh_months?: number | null
          refresh_set_at?: string | null
        }
        Update: {
          description?: string | null
          icon?: string | null
          id?: number
          image_url?: string | null
          name?: string
          organization_id?: string
          refresh_months?: number | null
          refresh_set_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "certifications_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      clearance_history: {
        Row: {
          admin_id: number | null
          changes_description: string | null
          created_at: string
          id: number
          new_level_id: number | null
          old_level_id: number | null
          organization_id: string
          user_id: number | null
        }
        Insert: {
          admin_id?: number | null
          changes_description?: string | null
          created_at?: string
          id?: number
          new_level_id?: number | null
          old_level_id?: number | null
          organization_id: string
          user_id?: number | null
        }
        Update: {
          admin_id?: number | null
          changes_description?: string | null
          created_at?: string
          id?: number
          new_level_id?: number | null
          old_level_id?: number | null
          organization_id?: string
          user_id?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "clearance_history_admin_id_fkey"
            columns: ["admin_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clearance_history_new_level_id_fkey"
            columns: ["new_level_id"]
            isOneToOne: false
            referencedRelation: "security_clearances"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clearance_history_old_level_id_fkey"
            columns: ["old_level_id"]
            isOneToOne: false
            referencedRelation: "security_clearances"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clearance_history_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clearance_history_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      commendations: {
        Row: {
          catalogued: boolean
          description: string | null
          icon: string | null
          id: number
          image_url: string | null
          name: string
          organization_id: string
          reputation_value: number
          ribbon: string
        }
        Insert: {
          catalogued?: boolean
          description?: string | null
          icon?: string | null
          id?: number
          image_url?: string | null
          name: string
          organization_id: string
          reputation_value?: number
          ribbon?: string
        }
        Update: {
          catalogued?: boolean
          description?: string | null
          icon?: string | null
          id?: number
          image_url?: string | null
          name?: string
          organization_id?: string
          reputation_value?: number
          ribbon?: string
        }
        Relationships: [
          {
            foreignKeyName: "commendations_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      comms_discord_links: {
        Row: {
          application_id: string
          commands_rev: number
          enabled: boolean
          guild_id: string
          keep_op_channels: boolean
          last_close_code: number | null
          last_heartbeat_at: string | null
          organization_id: string
          public_key: string
          reconnects: number
          state: string
          told_lost_at: string | null
          updated_at: string
          updated_by: number | null
        }
        Insert: {
          application_id: string
          commands_rev?: number
          enabled?: boolean
          guild_id: string
          keep_op_channels?: boolean
          last_close_code?: number | null
          last_heartbeat_at?: string | null
          organization_id: string
          public_key: string
          reconnects?: number
          state?: string
          told_lost_at?: string | null
          updated_at?: string
          updated_by?: number | null
        }
        Update: {
          application_id?: string
          commands_rev?: number
          enabled?: boolean
          guild_id?: string
          keep_op_channels?: boolean
          last_close_code?: number | null
          last_heartbeat_at?: string | null
          organization_id?: string
          public_key?: string
          reconnects?: number
          state?: string
          told_lost_at?: string | null
          updated_at?: string
          updated_by?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "comms_discord_links_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: true
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "comms_discord_links_updated_by_fkey"
            columns: ["organization_id", "updated_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      comms_discord_voice: {
        Row: {
          channel_id: string
          discord_user_id: string
          net_id: string
          organization_id: string
          user_id: number | null
        }
        Insert: {
          channel_id: string
          discord_user_id: string
          net_id: string
          organization_id: string
          user_id?: number | null
        }
        Update: {
          channel_id?: string
          discord_user_id?: string
          net_id?: string
          organization_id?: string
          user_id?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "comms_discord_voice_net_fkey"
            columns: ["net_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "comms_nets"
            referencedColumns: ["id", "organization_id"]
          },
          {
            foreignKeyName: "comms_discord_voice_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "comms_discord_voice_user_id_fkey"
            columns: ["organization_id", "user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      comms_log: {
        Row: {
          actor_id: number | null
          at: string
          carrier: string | null
          from_net_name: string | null
          id: string
          kind: string
          listen: string | null
          net_key: string
          net_name: string
          operation_id: string | null
          organization_id: string
          reached: number | null
          request_id: string | null
          session_id: string | null
          subject_id: number | null
          words: string | null
        }
        Insert: {
          actor_id?: number | null
          at?: string
          carrier?: string | null
          from_net_name?: string | null
          id?: string
          kind: string
          listen?: string | null
          net_key: string
          net_name: string
          operation_id?: string | null
          organization_id: string
          reached?: number | null
          request_id?: string | null
          session_id?: string | null
          subject_id?: number | null
          words?: string | null
        }
        Update: {
          actor_id?: number | null
          at?: string
          carrier?: string | null
          from_net_name?: string | null
          id?: string
          kind?: string
          listen?: string | null
          net_key?: string
          net_name?: string
          operation_id?: string | null
          organization_id?: string
          reached?: number | null
          request_id?: string | null
          session_id?: string | null
          subject_id?: number | null
          words?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "comms_log_actor_id_fkey"
            columns: ["organization_id", "actor_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "comms_log_operation_id_fkey"
            columns: ["organization_id", "operation_id"]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "comms_log_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "comms_log_request_id_fkey"
            columns: ["organization_id", "request_id"]
            isOneToOne: false
            referencedRelation: "service_requests"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "comms_log_session_id_fkey"
            columns: ["organization_id", "session_id"]
            isOneToOne: false
            referencedRelation: "comms_log_sessions"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "comms_log_subject_id_fkey"
            columns: ["organization_id", "subject_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      comms_log_sessions: {
        Row: {
          closed_at: string | null
          discord_channel_id: string | null
          discord_message_id: string | null
          id: string
          last_line_at: string
          mirror_claimed_until: string | null
          mirror_posts: string[] | null
          mirrored_through_at: string | null
          mirrored_through_id: string | null
          net_key: string
          opened_at: string
          organization_id: string
        }
        Insert: {
          closed_at?: string | null
          discord_channel_id?: string | null
          discord_message_id?: string | null
          id?: string
          last_line_at?: string
          mirror_claimed_until?: string | null
          mirror_posts?: string[] | null
          mirrored_through_at?: string | null
          mirrored_through_id?: string | null
          net_key: string
          opened_at?: string
          organization_id: string
        }
        Update: {
          closed_at?: string | null
          discord_channel_id?: string | null
          discord_message_id?: string | null
          id?: string
          last_line_at?: string
          mirror_claimed_until?: string | null
          mirror_posts?: string[] | null
          mirrored_through_at?: string | null
          mirrored_through_id?: string | null
          net_key?: string
          opened_at?: string
          organization_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "comms_log_sessions_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      comms_moves: {
        Row: {
          actor_id: number | null
          answered_at: string | null
          batch_id: string
          created_at: string
          expires_at: string
          from_room: string | null
          id: string
          net_name: string
          organization_id: string
          outcome: string
          reason: string | null
          room: string
          state: string
          target_user_id: number
        }
        Insert: {
          actor_id?: number | null
          answered_at?: string | null
          batch_id: string
          created_at?: string
          expires_at: string
          from_room?: string | null
          id?: string
          net_name: string
          organization_id: string
          outcome: string
          reason?: string | null
          room: string
          state?: string
          target_user_id: number
        }
        Update: {
          actor_id?: number | null
          answered_at?: string | null
          batch_id?: string
          created_at?: string
          expires_at?: string
          from_room?: string | null
          id?: string
          net_name?: string
          organization_id?: string
          outcome?: string
          reason?: string | null
          room?: string
          state?: string
          target_user_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "comms_moves_actor_id_fkey"
            columns: ["actor_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "comms_moves_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "comms_moves_target_user_id_fkey"
            columns: ["target_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      comms_net_access: {
        Row: {
          created_at: string
          created_by: number | null
          id: number
          mode: string
          net_id: string
          organization_id: string
          permission: string | null
          preset: string
          role_id: number | null
          unit_id: number | null
        }
        Insert: {
          created_at?: string
          created_by?: number | null
          id?: number
          mode: string
          net_id: string
          organization_id: string
          permission?: string | null
          preset: string
          role_id?: number | null
          unit_id?: number | null
        }
        Update: {
          created_at?: string
          created_by?: number | null
          id?: number
          mode?: string
          net_id?: string
          organization_id?: string
          permission?: string | null
          preset?: string
          role_id?: number | null
          unit_id?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "comms_net_access_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "comms_net_access_net_fk"
            columns: ["net_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "comms_nets"
            referencedColumns: ["id", "organization_id"]
          },
          {
            foreignKeyName: "comms_net_access_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "comms_net_access_role_id_fkey"
            columns: ["role_id"]
            isOneToOne: false
            referencedRelation: "roles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "comms_net_access_unit_id_fkey"
            columns: ["unit_id"]
            isOneToOne: false
            referencedRelation: "units"
            referencedColumns: ["id"]
          },
        ]
      }
      comms_net_calls: {
        Row: {
          body: string
          created_at: string
          expires_at: string
          id: string
          net_name: string
          organization_id: string
          reached: number
          room: string
          sender_id: number | null
        }
        Insert: {
          body: string
          created_at?: string
          expires_at: string
          id?: string
          net_name: string
          organization_id: string
          reached: number
          room: string
          sender_id?: number | null
        }
        Update: {
          body?: string
          created_at?: string
          expires_at?: string
          id?: string
          net_name?: string
          organization_id?: string
          reached?: number
          room?: string
          sender_id?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "comms_net_calls_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "comms_net_calls_sender_id_fkey"
            columns: ["sender_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      comms_nets: {
        Row: {
          address: string | null
          callsign: string | null
          carrier: string
          channel_slug: string | null
          created_at: string
          created_by: number | null
          discord_channel_id: string | null
          discord_channel_ours: boolean
          discord_note_message_id: string | null
          frequency: string | null
          id: string
          legacy_name: string | null
          name: string | null
          operation_id: string | null
          organization_id: string
          port: number | null
          purpose: string | null
          request_id: string | null
          scope: string
          sort_order: number
          unit_id: number | null
          updated_at: string
          url: string | null
        }
        Insert: {
          address?: string | null
          callsign?: string | null
          carrier: string
          channel_slug?: string | null
          created_at?: string
          created_by?: number | null
          discord_channel_id?: string | null
          discord_channel_ours?: boolean
          discord_note_message_id?: string | null
          frequency?: string | null
          id?: string
          legacy_name?: string | null
          name?: string | null
          operation_id?: string | null
          organization_id: string
          port?: number | null
          purpose?: string | null
          request_id?: string | null
          scope: string
          sort_order?: number
          unit_id?: number | null
          updated_at?: string
          url?: string | null
        }
        Update: {
          address?: string | null
          callsign?: string | null
          carrier?: string
          channel_slug?: string | null
          created_at?: string
          created_by?: number | null
          discord_channel_id?: string | null
          discord_channel_ours?: boolean
          discord_note_message_id?: string | null
          frequency?: string | null
          id?: string
          legacy_name?: string | null
          name?: string | null
          operation_id?: string | null
          organization_id?: string
          port?: number | null
          purpose?: string | null
          request_id?: string | null
          scope?: string
          sort_order?: number
          unit_id?: number | null
          updated_at?: string
          url?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "comms_nets_channel_fk"
            columns: ["organization_id", "channel_slug"]
            isOneToOne: true
            referencedRelation: "radio_channels"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "comms_nets_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "comms_nets_operation_id_fkey"
            columns: ["operation_id"]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "comms_nets_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "comms_nets_request_id_fkey"
            columns: ["request_id"]
            isOneToOne: true
            referencedRelation: "service_requests"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "comms_nets_unit_id_fkey"
            columns: ["unit_id"]
            isOneToOne: true
            referencedRelation: "units"
            referencedColumns: ["id"]
          },
        ]
      }
      comms_voice_leases: {
        Row: {
          expires_at: string
          listen: string
          organization_id: string
          room: string
          user_id: number
        }
        Insert: {
          expires_at: string
          listen: string
          organization_id: string
          room: string
          user_id: number
        }
        Update: {
          expires_at?: string
          listen?: string
          organization_id?: string
          room?: string
          user_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "comms_voice_leases_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "comms_voice_leases_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      conduct_records: {
        Row: {
          case_id: string | null
          created_at: string
          entered_by_id: number
          id: number
          judgment_id: string | null
          organization_id: string
          reason: string
          type: Database["public"]["Enums"]["conduct_record_type"]
          user_id: number
          withdrawn_at: string | null
          withdrawn_by_id: number | null
        }
        Insert: {
          case_id?: string | null
          created_at?: string
          entered_by_id: number
          id?: number
          judgment_id?: string | null
          organization_id: string
          reason: string
          type: Database["public"]["Enums"]["conduct_record_type"]
          user_id: number
          withdrawn_at?: string | null
          withdrawn_by_id?: number | null
        }
        Update: {
          case_id?: string | null
          created_at?: string
          entered_by_id?: number
          id?: number
          judgment_id?: string | null
          organization_id?: string
          reason?: string
          type?: Database["public"]["Enums"]["conduct_record_type"]
          user_id?: number
          withdrawn_at?: string | null
          withdrawn_by_id?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "conduct_records_case_fkey"
            columns: ["organization_id", "case_id"]
            isOneToOne: false
            referencedRelation: "hr_applications"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "conduct_records_entered_by_id_fkey"
            columns: ["entered_by_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "conduct_records_judgment_fkey"
            columns: ["organization_id", "judgment_id"]
            isOneToOne: false
            referencedRelation: "government_judgments"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "conduct_records_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "conduct_records_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "conduct_records_withdrawn_by_id_fkey"
            columns: ["withdrawn_by_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      content_reports: {
        Row: {
          content_author_id: number | null
          content_id: string
          content_org_id: string | null
          content_type: string
          created_at: string
          details: string | null
          id: number
          reason_category: string
          reporter_id: number
          reporter_org_id: string
          reviewed_at: string | null
          reviewed_by_id: string | null
          status: string
        }
        Insert: {
          content_author_id?: number | null
          content_id: string
          content_org_id?: string | null
          content_type: string
          created_at?: string
          details?: string | null
          id?: never
          reason_category: string
          reporter_id: number
          reporter_org_id: string
          reviewed_at?: string | null
          reviewed_by_id?: string | null
          status?: string
        }
        Update: {
          content_author_id?: number | null
          content_id?: string
          content_org_id?: string | null
          content_type?: string
          created_at?: string
          details?: string | null
          id?: never
          reason_category?: string
          reporter_id?: number
          reporter_org_id?: string
          reviewed_at?: string | null
          reviewed_by_id?: string | null
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "content_reports_content_author_id_fkey"
            columns: ["content_author_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "content_reports_content_org_id_fkey"
            columns: ["content_org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "content_reports_reporter_id_fkey"
            columns: ["reporter_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "content_reports_reporter_org_id_fkey"
            columns: ["reporter_org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      cron_locks: {
        Row: {
          job_name: string
          locked_at: string
          locked_until: string
          updated_at: string
          worker_id: string
        }
        Insert: {
          job_name: string
          locked_at?: string
          locked_until?: string
          updated_at?: string
          worker_id?: string
        }
        Update: {
          job_name?: string
          locked_at?: string
          locked_until?: string
          updated_at?: string
          worker_id?: string
        }
        Relationships: []
      }
      diplomatic_conversation_claims: {
        Row: {
          claimed_at: string
          claimed_by: number
          conversation_id: string
          organization_id: string
        }
        Insert: {
          claimed_at?: string
          claimed_by: number
          conversation_id: string
          organization_id: string
        }
        Update: {
          claimed_at?: string
          claimed_by?: number
          conversation_id?: string
          organization_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "diplomatic_conversation_claims_claimed_by_fkey"
            columns: ["organization_id", "claimed_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "diplomatic_conversation_claims_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      diplomatic_events: {
        Row: {
          actor_user_id: number | null
          created_at: string
          event_type: string
          id: string
          organization_id: string
          payload: Json
          target_org_id: string
        }
        Insert: {
          actor_user_id?: number | null
          created_at?: string
          event_type: string
          id?: string
          organization_id: string
          payload?: Json
          target_org_id: string
        }
        Update: {
          actor_user_id?: number | null
          created_at?: string
          event_type?: string
          id?: string
          organization_id?: string
          payload?: Json
          target_org_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "diplomatic_events_actor_user_id_fkey"
            columns: ["actor_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "diplomatic_events_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "diplomatic_events_target_org_id_fkey"
            columns: ["target_org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      diplomatic_health_ratings: {
        Row: {
          created_at: string
          id: string
          organization_id: string
          rating: string | null
          reading: string | null
          review_at: string | null
          review_flagged_at: string | null
          set_by_user_id: number
          target_org_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          id?: string
          organization_id: string
          rating?: string | null
          reading?: string | null
          review_at?: string | null
          review_flagged_at?: string | null
          set_by_user_id: number
          target_org_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          organization_id?: string
          rating?: string | null
          reading?: string | null
          review_at?: string | null
          review_flagged_at?: string | null
          set_by_user_id?: number
          target_org_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "diplomatic_health_ratings_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "diplomatic_health_ratings_set_by_user_id_fkey"
            columns: ["set_by_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "diplomatic_health_ratings_target_org_id_fkey"
            columns: ["target_org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      diplomatic_messages: {
        Row: {
          content: string
          conversation_id: string
          created_at: string
          id: string
          is_read: boolean
          organization_id: string
          partner_org_id: string
          sender_display_name: string
          sender_org_id: string
          sender_user_id: number
        }
        Insert: {
          content: string
          conversation_id: string
          created_at?: string
          id?: string
          is_read?: boolean
          organization_id: string
          partner_org_id: string
          sender_display_name: string
          sender_org_id: string
          sender_user_id: number
        }
        Update: {
          content?: string
          conversation_id?: string
          created_at?: string
          id?: string
          is_read?: boolean
          organization_id?: string
          partner_org_id?: string
          sender_display_name?: string
          sender_org_id?: string
          sender_user_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "diplomatic_messages_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "diplomatic_messages_partner_org_id_fkey"
            columns: ["partner_org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "diplomatic_messages_sender_org_id_fkey"
            columns: ["sender_org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "diplomatic_messages_sender_user_id_fkey"
            columns: ["sender_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      diplomatic_notes: {
        Row: {
          author_user_id: number
          content: string
          created_at: string
          id: string
          organization_id: string
          target_org_id: string
          updated_at: string
        }
        Insert: {
          author_user_id: number
          content: string
          created_at?: string
          id?: string
          organization_id: string
          target_org_id: string
          updated_at?: string
        }
        Update: {
          author_user_id?: number
          content?: string
          created_at?: string
          id?: string
          organization_id?: string
          target_org_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "diplomatic_notes_author_user_id_fkey"
            columns: ["author_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "diplomatic_notes_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "diplomatic_notes_target_org_id_fkey"
            columns: ["target_org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      diplomatic_reads: {
        Row: {
          conversation_id: string
          organization_id: string
          read_at: string
          user_id: number
        }
        Insert: {
          conversation_id: string
          organization_id: string
          read_at?: string
          user_id: number
        }
        Update: {
          conversation_id?: string
          organization_id?: string
          read_at?: string
          user_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "diplomatic_reads_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "diplomatic_reads_user_fkey"
            columns: ["organization_id", "user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      dossier_summaries: {
        Row: {
          generated_at: string
          organization_id: string
          summary: string
          target_id: string
        }
        Insert: {
          generated_at?: string
          organization_id: string
          summary: string
          target_id: string
        }
        Update: {
          generated_at?: string
          organization_id?: string
          summary?: string
          target_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "dossier_summaries_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      duty_element_members: {
        Row: {
          element_id: string
          id: string
          is_lead: boolean
          joined_at: string
          left_at: string | null
          organization_id: string
          seat: string
          shift_id: string
        }
        Insert: {
          element_id: string
          id?: string
          is_lead?: boolean
          joined_at?: string
          left_at?: string | null
          organization_id: string
          seat: string
          shift_id: string
        }
        Update: {
          element_id?: string
          id?: string
          is_lead?: boolean
          joined_at?: string
          left_at?: string | null
          organization_id?: string
          seat?: string
          shift_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "duty_element_members_element_fkey"
            columns: ["organization_id", "element_id"]
            isOneToOne: false
            referencedRelation: "duty_elements"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "duty_element_members_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "duty_element_members_shift_fkey"
            columns: ["organization_id", "shift_id"]
            isOneToOne: false
            referencedRelation: "duty_shifts"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      duty_elements: {
        Row: {
          callsign: string | null
          capability: string | null
          formed_at: string
          formed_by: number | null
          id: string
          kind: string
          net: string | null
          organization_id: string
          stood_down_at: string | null
          stood_down_by: number | null
          stood_down_reason: string | null
        }
        Insert: {
          callsign?: string | null
          capability?: string | null
          formed_at?: string
          formed_by?: number | null
          id?: string
          kind: string
          net?: string | null
          organization_id: string
          stood_down_at?: string | null
          stood_down_by?: number | null
          stood_down_reason?: string | null
        }
        Update: {
          callsign?: string | null
          capability?: string | null
          formed_at?: string
          formed_by?: number | null
          id?: string
          kind?: string
          net?: string | null
          organization_id?: string
          stood_down_at?: string | null
          stood_down_by?: number | null
          stood_down_reason?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "duty_elements_formed_by_fkey"
            columns: ["formed_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "duty_elements_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "duty_elements_stood_down_by_fkey"
            columns: ["stood_down_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      duty_shifts: {
        Row: {
          capability: string | null
          channel: string | null
          cleared_by: number | null
          created_at: string
          ended_at: string | null
          ended_reason: string | null
          ends_at: string
          id: string
          location: string | null
          organization_id: string
          started_at: string
          topped_up_at: string | null
          user_id: number
        }
        Insert: {
          capability?: string | null
          channel?: string | null
          cleared_by?: number | null
          created_at?: string
          ended_at?: string | null
          ended_reason?: string | null
          ends_at: string
          id?: string
          location?: string | null
          organization_id: string
          started_at?: string
          topped_up_at?: string | null
          user_id: number
        }
        Update: {
          capability?: string | null
          channel?: string | null
          cleared_by?: number | null
          created_at?: string
          ended_at?: string | null
          ended_reason?: string | null
          ends_at?: string
          id?: string
          location?: string | null
          organization_id?: string
          started_at?: string
          topped_up_at?: string | null
          user_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "duty_shifts_cleared_by_fkey"
            columns: ["cleared_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "duty_shifts_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "duty_shifts_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      duty_watches: {
        Row: {
          capability: string | null
          claimed_at: string | null
          created_at: string
          created_by: number | null
          ends_at: string
          gap_told_at: string | null
          holder_id: number | null
          id: string
          organization_id: string
          reminded_at: string | null
          starts_at: string
        }
        Insert: {
          capability?: string | null
          claimed_at?: string | null
          created_at?: string
          created_by?: number | null
          ends_at: string
          gap_told_at?: string | null
          holder_id?: number | null
          id?: string
          organization_id: string
          reminded_at?: string | null
          starts_at: string
        }
        Update: {
          capability?: string | null
          claimed_at?: string | null
          created_at?: string
          created_by?: number | null
          ends_at?: string
          gap_told_at?: string | null
          holder_id?: number | null
          id?: string
          organization_id?: string
          reminded_at?: string | null
          starts_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "duty_watches_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "duty_watches_holder_fkey"
            columns: ["organization_id", "holder_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "duty_watches_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      eam_messages: {
        Row: {
          body: string
          created_at: string
          current_rev: number | null
          discord_channel_id: string | null
          discord_message_id: string | null
          discord_outcome: string | null
          discord_ping: string | null
          fan_out_claimed_at: string | null
          fanned_out_at: string | null
          head_id: string | null
          id: string
          kind: string
          last_line_at: string | null
          operation_id: string | null
          organization_id: string
          over_cap: number | null
          reach: string
          reach_unit_id: number | null
          recipients: number | null
          request_id: string | null
          rev: number
          sender_id: number | null
          stood_down_at: string | null
          stood_down_by: number | null
          template_key: string | null
        }
        Insert: {
          body: string
          created_at?: string
          current_rev?: number | null
          discord_channel_id?: string | null
          discord_message_id?: string | null
          discord_outcome?: string | null
          discord_ping?: string | null
          fan_out_claimed_at?: string | null
          fanned_out_at?: string | null
          head_id?: string | null
          id?: string
          kind: string
          last_line_at?: string | null
          operation_id?: string | null
          organization_id: string
          over_cap?: number | null
          reach?: string
          reach_unit_id?: number | null
          recipients?: number | null
          request_id?: string | null
          rev: number
          sender_id?: number | null
          stood_down_at?: string | null
          stood_down_by?: number | null
          template_key?: string | null
        }
        Update: {
          body?: string
          created_at?: string
          current_rev?: number | null
          discord_channel_id?: string | null
          discord_message_id?: string | null
          discord_outcome?: string | null
          discord_ping?: string | null
          fan_out_claimed_at?: string | null
          fanned_out_at?: string | null
          head_id?: string | null
          id?: string
          kind?: string
          last_line_at?: string | null
          operation_id?: string | null
          organization_id?: string
          over_cap?: number | null
          reach?: string
          reach_unit_id?: number | null
          recipients?: number | null
          request_id?: string | null
          rev?: number
          sender_id?: number | null
          stood_down_at?: string | null
          stood_down_by?: number | null
          template_key?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "eam_messages_head_fk"
            columns: ["head_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "eam_messages"
            referencedColumns: ["id", "organization_id"]
          },
          {
            foreignKeyName: "eam_messages_operation_id_fkey"
            columns: ["operation_id"]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "eam_messages_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "eam_messages_reach_unit_fk"
            columns: ["organization_id", "reach_unit_id"]
            isOneToOne: false
            referencedRelation: "units"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "eam_messages_sender_id_fkey"
            columns: ["sender_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "eam_messages_stood_down_by_fkey"
            columns: ["stood_down_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      eam_recipients: {
        Row: {
          acked_rev: number | null
          app: string
          eam_id: string
          organization_id: string
          push: string
          state_rank: number | null
          user_id: number
        }
        Insert: {
          acked_rev?: number | null
          app?: string
          eam_id: string
          organization_id: string
          push?: string
          state_rank?: number | null
          user_id: number
        }
        Update: {
          acked_rev?: number | null
          app?: string
          eam_id?: string
          organization_id?: string
          push?: string
          state_rank?: number | null
          user_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "eam_recipients_eam_fk"
            columns: ["eam_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "eam_messages"
            referencedColumns: ["id", "organization_id"]
          },
          {
            foreignKeyName: "eam_recipients_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "eam_recipients_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      external_tools: {
        Row: {
          audience: string[]
          category: string | null
          created_at: string
          description: string
          icon: string
          id: number
          organization_id: string
          sort_order: number
          title: string
          url: string
        }
        Insert: {
          audience: string[]
          category?: string | null
          created_at?: string
          description: string
          icon: string
          id?: number
          organization_id: string
          sort_order?: number
          title: string
          url: string
        }
        Update: {
          audience?: string[]
          category?: string | null
          created_at?: string
          description?: string
          icon?: string
          id?: number
          organization_id?: string
          sort_order?: number
          title?: string
          url?: string
        }
        Relationships: [
          {
            foreignKeyName: "external_tools_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      fleet_berths: {
        Row: {
          capacity: number
          created_at: string
          created_by: number | null
          id: number
          max_size: string
          name: string
          organization_id: string
          platform_location_id: number | null
          sort_order: number
          storage_only: boolean
          updated_at: string
        }
        Insert: {
          capacity: number
          created_at?: string
          created_by?: number | null
          id?: never
          max_size: string
          name: string
          organization_id: string
          platform_location_id?: number | null
          sort_order?: number
          storage_only?: boolean
          updated_at?: string
        }
        Update: {
          capacity?: number
          created_at?: string
          created_by?: number | null
          id?: never
          max_size?: string
          name?: string
          organization_id?: string
          platform_location_id?: number | null
          sort_order?: number
          storage_only?: boolean
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "fleet_berths_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fleet_berths_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fleet_berths_platform_location_id_fkey"
            columns: ["platform_location_id"]
            isOneToOne: false
            referencedRelation: "platform_locations"
            referencedColumns: ["id"]
          },
        ]
      }
      fleet_bookings: {
        Row: {
          approved_at: string | null
          approved_by: number | null
          created_at: string
          created_by: number | null
          ended_at: string | null
          ended_by: number | null
          ended_reason: string | null
          ends_at: string
          holder_id: string
          holder_kind: string
          id: string
          organization_id: string
          requested_until: string | null
          starts_at: string
          state: string
          user_ship_id: number | null
        }
        Insert: {
          approved_at?: string | null
          approved_by?: number | null
          created_at?: string
          created_by?: number | null
          ended_at?: string | null
          ended_by?: number | null
          ended_reason?: string | null
          ends_at: string
          holder_id: string
          holder_kind: string
          id?: string
          organization_id: string
          requested_until?: string | null
          starts_at: string
          state?: string
          user_ship_id?: number | null
        }
        Update: {
          approved_at?: string | null
          approved_by?: number | null
          created_at?: string
          created_by?: number | null
          ended_at?: string | null
          ended_by?: number | null
          ended_reason?: string | null
          ends_at?: string
          holder_id?: string
          holder_kind?: string
          id?: string
          organization_id?: string
          requested_until?: string | null
          starts_at?: string
          state?: string
          user_ship_id?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "fleet_bookings_approved_by_fkey"
            columns: ["approved_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fleet_bookings_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fleet_bookings_ended_by_fkey"
            columns: ["ended_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fleet_bookings_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fleet_bookings_user_ship_id_fkey"
            columns: ["user_ship_id"]
            isOneToOne: false
            referencedRelation: "user_ships"
            referencedColumns: ["id"]
          },
        ]
      }
      fleet_diagram_editors: {
        Row: {
          diagram_id: string
          organization_id: string
          seen_at: string
          user_id: number
        }
        Insert: {
          diagram_id: string
          organization_id: string
          seen_at?: string
          user_id: number
        }
        Update: {
          diagram_id?: string
          organization_id?: string
          seen_at?: string
          user_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "fleet_diagram_editors_diagram_fkey"
            columns: ["organization_id", "diagram_id"]
            isOneToOne: false
            referencedRelation: "fleet_diagrams"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "fleet_diagram_editors_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fleet_diagram_editors_user_fkey"
            columns: ["organization_id", "user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      fleet_diagram_elements: {
        Row: {
          col: number
          cols: number
          diagram_id: string
          fleet_group_id: number | null
          id: string
          name: string
          organization_id: string
          purpose: string
          row: number
          rows: number
          sort_order: number
        }
        Insert: {
          col: number
          cols: number
          diagram_id: string
          fleet_group_id?: number | null
          id?: string
          name: string
          organization_id: string
          purpose?: string
          row: number
          rows: number
          sort_order?: number
        }
        Update: {
          col?: number
          cols?: number
          diagram_id?: string
          fleet_group_id?: number | null
          id?: string
          name?: string
          organization_id?: string
          purpose?: string
          row?: number
          rows?: number
          sort_order?: number
        }
        Relationships: [
          {
            foreignKeyName: "fleet_diagram_elements_diagram_fkey"
            columns: ["organization_id", "diagram_id"]
            isOneToOne: false
            referencedRelation: "fleet_diagrams"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "fleet_diagram_elements_group_fkey"
            columns: ["organization_id", "fleet_group_id"]
            isOneToOne: false
            referencedRelation: "fleet_groups"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "fleet_diagram_elements_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      fleet_diagram_nodes: {
        Row: {
          col: number
          diagram_id: string
          element_id: string | null
          id: string
          organization_id: string
          row: number
          sort_order: number
          user_ship_id: number | null
          want_capability: string | null
          want_size: string
        }
        Insert: {
          col: number
          diagram_id: string
          element_id?: string | null
          id?: string
          organization_id: string
          row: number
          sort_order?: number
          user_ship_id?: number | null
          want_capability?: string | null
          want_size: string
        }
        Update: {
          col?: number
          diagram_id?: string
          element_id?: string | null
          id?: string
          organization_id?: string
          row?: number
          sort_order?: number
          user_ship_id?: number | null
          want_capability?: string | null
          want_size?: string
        }
        Relationships: [
          {
            foreignKeyName: "fleet_diagram_nodes_diagram_fkey"
            columns: ["organization_id", "diagram_id"]
            isOneToOne: false
            referencedRelation: "fleet_diagrams"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "fleet_diagram_nodes_element_fkey"
            columns: ["organization_id", "diagram_id", "element_id"]
            isOneToOne: false
            referencedRelation: "fleet_diagram_elements"
            referencedColumns: ["organization_id", "diagram_id", "id"]
          },
          {
            foreignKeyName: "fleet_diagram_nodes_hull_fkey"
            columns: ["organization_id", "user_ship_id"]
            isOneToOne: false
            referencedRelation: "user_ships"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "fleet_diagram_nodes_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      fleet_diagrams: {
        Row: {
          archived_at: string | null
          archived_by: number | null
          created_at: string
          created_by: number | null
          from_template: string | null
          id: string
          is_template: boolean
          kind: string
          name: string
          operation_id: string | null
          organization_id: string
          unachievable_told_at: string | null
          updated_at: string
          updated_by: number | null
        }
        Insert: {
          archived_at?: string | null
          archived_by?: number | null
          created_at?: string
          created_by?: number | null
          from_template?: string | null
          id?: string
          is_template?: boolean
          kind: string
          name: string
          operation_id?: string | null
          organization_id: string
          unachievable_told_at?: string | null
          updated_at?: string
          updated_by?: number | null
        }
        Update: {
          archived_at?: string | null
          archived_by?: number | null
          created_at?: string
          created_by?: number | null
          from_template?: string | null
          id?: string
          is_template?: boolean
          kind?: string
          name?: string
          operation_id?: string | null
          organization_id?: string
          unachievable_told_at?: string | null
          updated_at?: string
          updated_by?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "fleet_diagrams_archived_by_fkey"
            columns: ["organization_id", "archived_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "fleet_diagrams_created_by_fkey"
            columns: ["organization_id", "created_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "fleet_diagrams_operation_fkey"
            columns: ["organization_id", "operation_id"]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "fleet_diagrams_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fleet_diagrams_updated_by_fkey"
            columns: ["organization_id", "updated_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      fleet_group_ships: {
        Row: {
          assigned_at: string | null
          fleet_group_id: number
          id: number
          sort_order: number
          user_ship_id: number
        }
        Insert: {
          assigned_at?: string | null
          fleet_group_id: number
          id?: number
          sort_order?: number
          user_ship_id: number
        }
        Update: {
          assigned_at?: string | null
          fleet_group_id?: number
          id?: number
          sort_order?: number
          user_ship_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "fleet_group_ships_fleet_group_id_fkey"
            columns: ["fleet_group_id"]
            isOneToOne: false
            referencedRelation: "fleet_groups"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fleet_group_ships_user_ship_id_fkey"
            columns: ["user_ship_id"]
            isOneToOne: false
            referencedRelation: "user_ships"
            referencedColumns: ["id"]
          },
        ]
      }
      fleet_groups: {
        Row: {
          commander_id: number | null
          created_at: string | null
          description: string | null
          icon: string | null
          id: number
          name: string
          organization_id: string
          parent_id: number | null
          sort_order: number | null
          type: string
          updated_at: string
        }
        Insert: {
          commander_id?: number | null
          created_at?: string | null
          description?: string | null
          icon?: string | null
          id?: number
          name: string
          organization_id: string
          parent_id?: number | null
          sort_order?: number | null
          type?: string
          updated_at?: string
        }
        Update: {
          commander_id?: number | null
          created_at?: string | null
          description?: string | null
          icon?: string | null
          id?: number
          name?: string
          organization_id?: string
          parent_id?: number | null
          sort_order?: number | null
          type?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "fleet_groups_commander_id_fkey"
            columns: ["commander_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fleet_groups_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fleet_groups_parent_id_fkey"
            columns: ["parent_id"]
            isOneToOne: false
            referencedRelation: "fleet_groups"
            referencedColumns: ["id"]
          },
        ]
      }
      fleet_hull_events: {
        Row: {
          actor_id: number | null
          created_at: string
          from_label: string | null
          id: number
          kind: string
          operation_id: string | null
          organization_id: string
          to_label: string | null
          user_ship_id: number
        }
        Insert: {
          actor_id?: number | null
          created_at?: string
          from_label?: string | null
          id?: never
          kind: string
          operation_id?: string | null
          organization_id: string
          to_label?: string | null
          user_ship_id: number
        }
        Update: {
          actor_id?: number | null
          created_at?: string
          from_label?: string | null
          id?: never
          kind?: string
          operation_id?: string | null
          organization_id?: string
          to_label?: string | null
          user_ship_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "fleet_hull_events_actor_id_fkey"
            columns: ["actor_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fleet_hull_events_operation_id_fkey"
            columns: ["operation_id"]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fleet_hull_events_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fleet_hull_events_user_ship_id_fkey"
            columns: ["user_ship_id"]
            isOneToOne: false
            referencedRelation: "user_ships"
            referencedColumns: ["id"]
          },
        ]
      }
      fleet_loans: {
        Row: {
          alliance_term_id: string | null
          borrower_guest_user_id: number | null
          borrower_label: string | null
          borrower_org_id: string | null
          borrower_user_id: number | null
          condition_back: string | null
          condition_out: string | null
          created_at: string
          due_at: string | null
          extended_count: number
          handover_note: string | null
          id: string
          issued_at: string | null
          issued_by: number | null
          nudge_count: number
          nudged_at: string | null
          organization_id: string
          overdue_told: number
          return_outcome: string | null
          returned_at: string | null
          returned_by: number | null
          source: string
          user_ship_id: number
        }
        Insert: {
          alliance_term_id?: string | null
          borrower_guest_user_id?: number | null
          borrower_label?: string | null
          borrower_org_id?: string | null
          borrower_user_id?: number | null
          condition_back?: string | null
          condition_out?: string | null
          created_at?: string
          due_at?: string | null
          extended_count?: number
          handover_note?: string | null
          id?: string
          issued_at?: string | null
          issued_by?: number | null
          nudge_count?: number
          nudged_at?: string | null
          organization_id: string
          overdue_told?: number
          return_outcome?: string | null
          returned_at?: string | null
          returned_by?: number | null
          source: string
          user_ship_id: number
        }
        Update: {
          alliance_term_id?: string | null
          borrower_guest_user_id?: number | null
          borrower_label?: string | null
          borrower_org_id?: string | null
          borrower_user_id?: number | null
          condition_back?: string | null
          condition_out?: string | null
          created_at?: string
          due_at?: string | null
          extended_count?: number
          handover_note?: string | null
          id?: string
          issued_at?: string | null
          issued_by?: number | null
          nudge_count?: number
          nudged_at?: string | null
          organization_id?: string
          overdue_told?: number
          return_outcome?: string | null
          returned_at?: string | null
          returned_by?: number | null
          source?: string
          user_ship_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "fleet_loans_borrower_fkey"
            columns: ["organization_id", "borrower_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "fleet_loans_guest_fkey"
            columns: ["borrower_org_id", "borrower_guest_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "fleet_loans_hull_fkey"
            columns: ["organization_id", "user_ship_id"]
            isOneToOne: false
            referencedRelation: "user_ships"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "fleet_loans_issued_by_fkey"
            columns: ["organization_id", "issued_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "fleet_loans_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fleet_loans_returned_by_fkey"
            columns: ["organization_id", "returned_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "fleet_loans_term_fkey"
            columns: ["organization_id", "alliance_term_id"]
            isOneToOne: false
            referencedRelation: "alliance_terms"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      fleet_repairs: {
        Row: {
          account_id: number | null
          assigned_at: string | null
          assigned_by: number | null
          assignee_user_id: number | null
          charge_posted_at: string | null
          closed_at: string | null
          closed_by: number | null
          cost: number | null
          estimate: number | null
          fault: string | null
          id: string
          loan_id: string | null
          names_user_id: number | null
          operation_id: string | null
          organization_id: string
          parts_request_id: string | null
          raised_at: string
          raised_by: number | null
          ready_by: string | null
          report: string
          state: string
          user_ship_id: number
          version: number
        }
        Insert: {
          account_id?: number | null
          assigned_at?: string | null
          assigned_by?: number | null
          assignee_user_id?: number | null
          charge_posted_at?: string | null
          closed_at?: string | null
          closed_by?: number | null
          cost?: number | null
          estimate?: number | null
          fault?: string | null
          id?: string
          loan_id?: string | null
          names_user_id?: number | null
          operation_id?: string | null
          organization_id: string
          parts_request_id?: string | null
          raised_at?: string
          raised_by?: number | null
          ready_by?: string | null
          report: string
          state?: string
          user_ship_id: number
          version?: number
        }
        Update: {
          account_id?: number | null
          assigned_at?: string | null
          assigned_by?: number | null
          assignee_user_id?: number | null
          charge_posted_at?: string | null
          closed_at?: string | null
          closed_by?: number | null
          cost?: number | null
          estimate?: number | null
          fault?: string | null
          id?: string
          loan_id?: string | null
          names_user_id?: number | null
          operation_id?: string | null
          organization_id?: string
          parts_request_id?: string | null
          raised_at?: string
          raised_by?: number | null
          ready_by?: string | null
          report?: string
          state?: string
          user_ship_id?: number
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "fleet_repairs_account_fkey"
            columns: ["organization_id", "account_id"]
            isOneToOne: false
            referencedRelation: "treasury_accounts"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "fleet_repairs_assigned_by_fkey"
            columns: ["organization_id", "assigned_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "fleet_repairs_assignee_fkey"
            columns: ["organization_id", "assignee_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "fleet_repairs_closed_by_fkey"
            columns: ["organization_id", "closed_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "fleet_repairs_hull_fkey"
            columns: ["organization_id", "user_ship_id"]
            isOneToOne: false
            referencedRelation: "user_ships"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "fleet_repairs_loan_fkey"
            columns: ["organization_id", "loan_id"]
            isOneToOne: false
            referencedRelation: "fleet_loans"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "fleet_repairs_names_user_fkey"
            columns: ["organization_id", "names_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "fleet_repairs_operation_fkey"
            columns: ["organization_id", "operation_id"]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "fleet_repairs_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fleet_repairs_parts_fkey"
            columns: ["organization_id", "parts_request_id"]
            isOneToOne: false
            referencedRelation: "warehouse_requests"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "fleet_repairs_raised_by_fkey"
            columns: ["organization_id", "raised_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      government_branches: {
        Row: {
          archived_at: string | null
          branch_type: string
          created_at: string
          description: string | null
          icon: string | null
          id: number
          name: string
          organization_id: string
          sort_order: number
        }
        Insert: {
          archived_at?: string | null
          branch_type?: string
          created_at?: string
          description?: string | null
          icon?: string | null
          id?: never
          name: string
          organization_id: string
          sort_order?: number
        }
        Update: {
          archived_at?: string | null
          branch_type?: string
          created_at?: string
          description?: string | null
          icon?: string | null
          id?: never
          name?: string
          organization_id?: string
          sort_order?: number
        }
        Relationships: [
          {
            foreignKeyName: "government_branches_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      government_case_bench: {
        Row: {
          case_id: string
          draw_id: string
          holder_id: number
          id: string
          left_at: string | null
          left_reason: string | null
          member_id: number
          organization_id: string
          position_id: number
          seated_at: string
        }
        Insert: {
          case_id: string
          draw_id: string
          holder_id: number
          id?: string
          left_at?: string | null
          left_reason?: string | null
          member_id: number
          organization_id: string
          position_id: number
          seated_at?: string
        }
        Update: {
          case_id?: string
          draw_id?: string
          holder_id?: number
          id?: string
          left_at?: string | null
          left_reason?: string | null
          member_id?: number
          organization_id?: string
          position_id?: number
          seated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "government_case_bench_case_fkey"
            columns: ["organization_id", "case_id"]
            isOneToOne: false
            referencedRelation: "government_cases"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "government_case_bench_draw_fkey"
            columns: ["organization_id", "draw_id"]
            isOneToOne: false
            referencedRelation: "government_case_draws"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "government_case_bench_holder_fkey"
            columns: ["organization_id", "holder_id"]
            isOneToOne: false
            referencedRelation: "government_position_holders"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "government_case_bench_member_fkey"
            columns: ["organization_id", "member_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "government_case_bench_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "government_case_bench_position_fkey"
            columns: ["organization_id", "position_id"]
            isOneToOne: false
            referencedRelation: "government_positions"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      government_case_draws: {
        Row: {
          case_id: string
          draw_no: number
          drawn: number[]
          drawn_at: string
          eligible: number[]
          id: string
          organization_id: string
          reason: string
          recused_count: number
        }
        Insert: {
          case_id: string
          draw_no: number
          drawn: number[]
          drawn_at?: string
          eligible: number[]
          id?: string
          organization_id: string
          reason: string
          recused_count?: number
        }
        Update: {
          case_id?: string
          draw_no?: number
          drawn?: number[]
          drawn_at?: string
          eligible?: number[]
          id?: string
          organization_id?: string
          reason?: string
          recused_count?: number
        }
        Relationships: [
          {
            foreignKeyName: "government_case_draws_case_fkey"
            columns: ["organization_id", "case_id"]
            isOneToOne: false
            referencedRelation: "government_cases"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "government_case_draws_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      government_case_statements: {
        Row: {
          author_id: number
          body: string
          case_id: string
          created_at: string
          edited_at: string | null
          id: string
          organization_id: string
          role: string
          turn: number
        }
        Insert: {
          author_id: number
          body: string
          case_id: string
          created_at?: string
          edited_at?: string | null
          id?: string
          organization_id: string
          role: string
          turn: number
        }
        Update: {
          author_id?: number
          body?: string
          case_id?: string
          created_at?: string
          edited_at?: string | null
          id?: string
          organization_id?: string
          role?: string
          turn?: number
        }
        Relationships: [
          {
            foreignKeyName: "government_case_statements_author_fkey"
            columns: ["organization_id", "author_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "government_case_statements_case_fkey"
            columns: ["organization_id", "case_id"]
            isOneToOne: false
            referencedRelation: "government_cases"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "government_case_statements_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      government_cases: {
        Row: {
          accused_id: number | null
          advocate_answers: boolean
          advocate_id: number | null
          advocate_state: string | null
          allegation: string
          answer_due_at: string | null
          appeal_of_judgment_id: string | null
          basis: string
          called_id: number | null
          conduct_record_id: number | null
          election_id: number | null
          end_note: string | null
          end_reason: string | null
          ended_at: string | null
          hearing_closed: boolean
          holder_id: number | null
          hr_case_id: string | null
          id: string
          in_game: boolean
          kind: string
          lapse_due_at: string
          links: Json
          mode: string
          opened_at: string
          order_id: string | null
          organization_id: string
          other_party_id: number | null
          paused_at: string | null
          putter_id: number | null
          ref_seq: number
          ref_year: number
          referred_by_id: number
          respondent_id: number | null
          state: string
          subject_key: string
          turn: number
          turn_due_at: string | null
          turn_flagged_at: string | null
        }
        Insert: {
          accused_id?: number | null
          advocate_answers?: boolean
          advocate_id?: number | null
          advocate_state?: string | null
          allegation: string
          answer_due_at?: string | null
          appeal_of_judgment_id?: string | null
          basis: string
          called_id?: number | null
          conduct_record_id?: number | null
          election_id?: number | null
          end_note?: string | null
          end_reason?: string | null
          ended_at?: string | null
          hearing_closed?: boolean
          holder_id?: number | null
          hr_case_id?: string | null
          id?: string
          in_game: boolean
          kind: string
          lapse_due_at: string
          links?: Json
          mode: string
          opened_at?: string
          order_id?: string | null
          organization_id: string
          other_party_id?: number | null
          paused_at?: string | null
          putter_id?: number | null
          ref_seq: number
          ref_year: number
          referred_by_id: number
          respondent_id?: number | null
          state?: string
          subject_key: string
          turn?: number
          turn_due_at?: string | null
          turn_flagged_at?: string | null
        }
        Update: {
          accused_id?: number | null
          advocate_answers?: boolean
          advocate_id?: number | null
          advocate_state?: string | null
          allegation?: string
          answer_due_at?: string | null
          appeal_of_judgment_id?: string | null
          basis?: string
          called_id?: number | null
          conduct_record_id?: number | null
          election_id?: number | null
          end_note?: string | null
          end_reason?: string | null
          ended_at?: string | null
          hearing_closed?: boolean
          holder_id?: number | null
          hr_case_id?: string | null
          id?: string
          in_game?: boolean
          kind?: string
          lapse_due_at?: string
          links?: Json
          mode?: string
          opened_at?: string
          order_id?: string | null
          organization_id?: string
          other_party_id?: number | null
          paused_at?: string | null
          putter_id?: number | null
          ref_seq?: number
          ref_year?: number
          referred_by_id?: number
          respondent_id?: number | null
          state?: string
          subject_key?: string
          turn?: number
          turn_due_at?: string | null
          turn_flagged_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "government_cases_accused_fkey"
            columns: ["organization_id", "accused_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "government_cases_advocate_fkey"
            columns: ["organization_id", "advocate_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "government_cases_appeal_of_fkey"
            columns: ["organization_id", "appeal_of_judgment_id"]
            isOneToOne: false
            referencedRelation: "government_judgments"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "government_cases_called_fkey"
            columns: ["organization_id", "called_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "government_cases_conduct_record_fkey"
            columns: ["organization_id", "conduct_record_id"]
            isOneToOne: false
            referencedRelation: "conduct_records"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "government_cases_election_fkey"
            columns: ["organization_id", "election_id"]
            isOneToOne: false
            referencedRelation: "government_elections"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "government_cases_holder_fkey"
            columns: ["organization_id", "holder_id"]
            isOneToOne: false
            referencedRelation: "government_position_holders"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "government_cases_hr_case_fkey"
            columns: ["organization_id", "hr_case_id"]
            isOneToOne: false
            referencedRelation: "hr_applications"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "government_cases_order_fkey"
            columns: ["organization_id", "order_id"]
            isOneToOne: false
            referencedRelation: "government_orders"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "government_cases_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "government_cases_other_party_fkey"
            columns: ["organization_id", "other_party_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "government_cases_putter_fkey"
            columns: ["organization_id", "putter_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "government_cases_referred_by_fkey"
            columns: ["organization_id", "referred_by_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "government_cases_respondent_fkey"
            columns: ["organization_id", "respondent_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      government_clock: {
        Row: {
          first_watched_at: string
          last_tick_at: string
          organization_id: string
          updated_at: string
          watching_since: string | null
        }
        Insert: {
          first_watched_at: string
          last_tick_at: string
          organization_id: string
          updated_at?: string
          watching_since?: string | null
        }
        Update: {
          first_watched_at?: string
          last_tick_at?: string
          organization_id?: string
          updated_at?: string
          watching_since?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "government_clock_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: true
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      government_configs: {
        Row: {
          constitution_content: Json | null
          created_at: string
          description: string | null
          government_type: string
          id: string
          justice_hears_removal: boolean
          justice_mode: string
          name: string
          organization_id: string
          tabs: string[] | null
          updated_at: string
        }
        Insert: {
          constitution_content?: Json | null
          created_at?: string
          description?: string | null
          government_type?: string
          id?: string
          justice_hears_removal?: boolean
          justice_mode?: string
          name?: string
          organization_id: string
          tabs?: string[] | null
          updated_at?: string
        }
        Update: {
          constitution_content?: Json | null
          created_at?: string
          description?: string | null
          government_type?: string
          id?: string
          justice_hears_removal?: boolean
          justice_mode?: string
          name?: string
          organization_id?: string
          tabs?: string[] | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "government_configs_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: true
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      government_election_candidates: {
        Row: {
          declared_at: string
          election_id: number
          id: number
          is_winner: boolean
          organization_id: string
          platform_statement: string | null
          user_id: number
          vote_count: number | null
          vote_percentage: number | null
          withdrawn_at: string | null
        }
        Insert: {
          declared_at?: string
          election_id: number
          id?: never
          is_winner?: boolean
          organization_id: string
          platform_statement?: string | null
          user_id: number
          vote_count?: number | null
          vote_percentage?: number | null
          withdrawn_at?: string | null
        }
        Update: {
          declared_at?: string
          election_id?: number
          id?: never
          is_winner?: boolean
          organization_id?: string
          platform_statement?: string | null
          user_id?: number
          vote_count?: number | null
          vote_percentage?: number | null
          withdrawn_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "government_election_candidates_election_id_fkey"
            columns: ["election_id"]
            isOneToOne: false
            referencedRelation: "government_elections"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "government_election_candidates_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "government_election_candidates_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      government_election_count_seen: {
        Row: {
          election_id: number
          organization_id: string
          seen_at: string
          user_id: number
        }
        Insert: {
          election_id: number
          organization_id: string
          seen_at?: string
          user_id: number
        }
        Update: {
          election_id?: number
          organization_id?: string
          seen_at?: string
          user_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "government_election_count_seen_election_fkey"
            columns: ["organization_id", "election_id"]
            isOneToOne: false
            referencedRelation: "government_elections"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "government_election_count_seen_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "government_election_count_seen_user_fkey"
            columns: ["organization_id", "user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      government_election_voter_registry: {
        Row: {
          election_id: number
          id: number
          organization_id: string
          sealed_at: string | null
          user_id: number
          voted_at: string
        }
        Insert: {
          election_id: number
          id?: never
          organization_id: string
          sealed_at?: string | null
          user_id: number
          voted_at?: string
        }
        Update: {
          election_id?: number
          id?: never
          organization_id?: string
          sealed_at?: string | null
          user_id?: number
          voted_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "government_election_voter_registry_election_id_fkey"
            columns: ["election_id"]
            isOneToOne: false
            referencedRelation: "government_elections"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "government_election_voter_registry_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "government_election_voter_registry_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      government_election_votes: {
        Row: {
          candidate_id: number
          cast_at: string
          election_id: number
          id: string
          organization_id: string
          rank_order: number | null
          voter_hash: string
        }
        Insert: {
          candidate_id: number
          cast_at?: string
          election_id: number
          id?: string
          organization_id: string
          rank_order?: number | null
          voter_hash: string
        }
        Update: {
          candidate_id?: number
          cast_at?: string
          election_id?: number
          id?: string
          organization_id?: string
          rank_order?: number | null
          voter_hash?: string
        }
        Relationships: [
          {
            foreignKeyName: "government_election_votes_candidate_id_fkey"
            columns: ["candidate_id"]
            isOneToOne: false
            referencedRelation: "government_election_candidates"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "government_election_votes_election_id_fkey"
            columns: ["election_id"]
            isOneToOne: false
            referencedRelation: "government_elections"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "government_election_votes_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      government_elections: {
        Row: {
          allow_runoff: boolean
          candidacy_end: string | null
          candidacy_opened_at: string | null
          candidacy_opened_by: string | null
          candidacy_start: string | null
          certified_at: string | null
          certified_by_id: number | null
          certify_told_at: string | null
          concluded_at: string | null
          conclusion_reason: string | null
          count_outcome: string | null
          counted_at: string | null
          counting_started_at: string | null
          created_at: string
          created_by_id: number
          description: string | null
          election_type: string
          eligible_voter_count: number | null
          ended_by: string | null
          flag_reason: string | null
          flag_told_at: string | null
          flagged_at: string | null
          id: number
          is_by_election: boolean
          max_winners: number
          min_candidates: number
          min_vote_threshold_pct: number | null
          min_voter_turnout_pct: number | null
          nominations_closed_at: string | null
          nominations_closed_by: string | null
          organization_id: string
          parent_election_id: number | null
          polls_closed_at: string | null
          polls_closed_by: string | null
          position_id: number
          remaining_term_days: number | null
          runoff_top_n: number
          status: string
          title: string
          total_votes_cast: number | null
          updated_at: string
          voting_end: string | null
          voting_opened_at: string | null
          voting_opened_by: string | null
          voting_start: string | null
        }
        Insert: {
          allow_runoff?: boolean
          candidacy_end?: string | null
          candidacy_opened_at?: string | null
          candidacy_opened_by?: string | null
          candidacy_start?: string | null
          certified_at?: string | null
          certified_by_id?: number | null
          certify_told_at?: string | null
          concluded_at?: string | null
          conclusion_reason?: string | null
          count_outcome?: string | null
          counted_at?: string | null
          counting_started_at?: string | null
          created_at?: string
          created_by_id: number
          description?: string | null
          election_type?: string
          eligible_voter_count?: number | null
          ended_by?: string | null
          flag_reason?: string | null
          flag_told_at?: string | null
          flagged_at?: string | null
          id?: never
          is_by_election?: boolean
          max_winners?: number
          min_candidates?: number
          min_vote_threshold_pct?: number | null
          min_voter_turnout_pct?: number | null
          nominations_closed_at?: string | null
          nominations_closed_by?: string | null
          organization_id: string
          parent_election_id?: number | null
          polls_closed_at?: string | null
          polls_closed_by?: string | null
          position_id: number
          remaining_term_days?: number | null
          runoff_top_n?: number
          status?: string
          title: string
          total_votes_cast?: number | null
          updated_at?: string
          voting_end?: string | null
          voting_opened_at?: string | null
          voting_opened_by?: string | null
          voting_start?: string | null
        }
        Update: {
          allow_runoff?: boolean
          candidacy_end?: string | null
          candidacy_opened_at?: string | null
          candidacy_opened_by?: string | null
          candidacy_start?: string | null
          certified_at?: string | null
          certified_by_id?: number | null
          certify_told_at?: string | null
          concluded_at?: string | null
          conclusion_reason?: string | null
          count_outcome?: string | null
          counted_at?: string | null
          counting_started_at?: string | null
          created_at?: string
          created_by_id?: number
          description?: string | null
          election_type?: string
          eligible_voter_count?: number | null
          ended_by?: string | null
          flag_reason?: string | null
          flag_told_at?: string | null
          flagged_at?: string | null
          id?: never
          is_by_election?: boolean
          max_winners?: number
          min_candidates?: number
          min_vote_threshold_pct?: number | null
          min_voter_turnout_pct?: number | null
          nominations_closed_at?: string | null
          nominations_closed_by?: string | null
          organization_id?: string
          parent_election_id?: number | null
          polls_closed_at?: string | null
          polls_closed_by?: string | null
          position_id?: number
          remaining_term_days?: number | null
          runoff_top_n?: number
          status?: string
          title?: string
          total_votes_cast?: number | null
          updated_at?: string
          voting_end?: string | null
          voting_opened_at?: string | null
          voting_opened_by?: string | null
          voting_start?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "government_elections_certified_by_id_fkey"
            columns: ["certified_by_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "government_elections_created_by_id_fkey"
            columns: ["created_by_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "government_elections_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "government_elections_parent_election_id_fkey"
            columns: ["parent_election_id"]
            isOneToOne: false
            referencedRelation: "government_elections"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "government_elections_position_id_fkey"
            columns: ["position_id"]
            isOneToOne: false
            referencedRelation: "government_positions"
            referencedColumns: ["id"]
          },
        ]
      }
      government_judgment_signatures: {
        Row: {
          dissent: string | null
          id: string
          judgment_id: string
          kind: string
          member_id: number
          office_label: string
          organization_id: string
          signed_at: string
          version: number
        }
        Insert: {
          dissent?: string | null
          id?: string
          judgment_id: string
          kind: string
          member_id: number
          office_label: string
          organization_id: string
          signed_at?: string
          version: number
        }
        Update: {
          dissent?: string | null
          id?: string
          judgment_id?: string
          kind?: string
          member_id?: number
          office_label?: string
          organization_id?: string
          signed_at?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "government_judgment_signatures_judgment_fkey"
            columns: ["organization_id", "judgment_id"]
            isOneToOne: false
            referencedRelation: "government_judgments"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "government_judgment_signatures_member_fkey"
            columns: ["organization_id", "member_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "government_judgment_signatures_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      government_judgments: {
        Row: {
          appeal_due_at: string | null
          appeal_outcome: string | null
          body: string | null
          case_id: string
          created_at: string
          drafted_by: number | null
          entered_at: string | null
          finding: string
          id: string
          lapsed: boolean
          organization_id: string
          replaced_by_judgment_id: string | null
          state: string
          updated_at: string
          version: number
        }
        Insert: {
          appeal_due_at?: string | null
          appeal_outcome?: string | null
          body?: string | null
          case_id: string
          created_at?: string
          drafted_by?: number | null
          entered_at?: string | null
          finding: string
          id?: string
          lapsed?: boolean
          organization_id: string
          replaced_by_judgment_id?: string | null
          state?: string
          updated_at?: string
          version?: number
        }
        Update: {
          appeal_due_at?: string | null
          appeal_outcome?: string | null
          body?: string | null
          case_id?: string
          created_at?: string
          drafted_by?: number | null
          entered_at?: string | null
          finding?: string
          id?: string
          lapsed?: boolean
          organization_id?: string
          replaced_by_judgment_id?: string | null
          state?: string
          updated_at?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "government_judgments_case_fkey"
            columns: ["organization_id", "case_id"]
            isOneToOne: false
            referencedRelation: "government_cases"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "government_judgments_drafted_by_fkey"
            columns: ["organization_id", "drafted_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "government_judgments_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "government_judgments_replaced_by_fkey"
            columns: ["organization_id", "replaced_by_judgment_id"]
            isOneToOne: false
            referencedRelation: "government_judgments"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      government_legislation: {
        Row: {
          author_id: number
          body: Json
          created_at: string
          id: number
          is_constitutional_amendment: boolean
          organization_id: string
          parent_action: string | null
          parent_legislation_id: number | null
          passed_at: string | null
          repeal_reason: string | null
          repealed_at: string | null
          repealed_by_legislation_id: number | null
          sponsor_position_id: number | null
          stalled_flagged_at: string | null
          status: string
          summary: string | null
          title: string
          updated_at: string
          veto_reason: string | null
          vetoed_at: string | null
          vetoed_by_id: number | null
          votes_abstain: number
          votes_against: number
          votes_for: number
          voting_end: string | null
          voting_start: string | null
        }
        Insert: {
          author_id: number
          body?: Json
          created_at?: string
          id?: never
          is_constitutional_amendment?: boolean
          organization_id: string
          parent_action?: string | null
          parent_legislation_id?: number | null
          passed_at?: string | null
          repeal_reason?: string | null
          repealed_at?: string | null
          repealed_by_legislation_id?: number | null
          sponsor_position_id?: number | null
          stalled_flagged_at?: string | null
          status?: string
          summary?: string | null
          title: string
          updated_at?: string
          veto_reason?: string | null
          vetoed_at?: string | null
          vetoed_by_id?: number | null
          votes_abstain?: number
          votes_against?: number
          votes_for?: number
          voting_end?: string | null
          voting_start?: string | null
        }
        Update: {
          author_id?: number
          body?: Json
          created_at?: string
          id?: never
          is_constitutional_amendment?: boolean
          organization_id?: string
          parent_action?: string | null
          parent_legislation_id?: number | null
          passed_at?: string | null
          repeal_reason?: string | null
          repealed_at?: string | null
          repealed_by_legislation_id?: number | null
          sponsor_position_id?: number | null
          stalled_flagged_at?: string | null
          status?: string
          summary?: string | null
          title?: string
          updated_at?: string
          veto_reason?: string | null
          vetoed_at?: string | null
          vetoed_by_id?: number | null
          votes_abstain?: number
          votes_against?: number
          votes_for?: number
          voting_end?: string | null
          voting_start?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "government_legislation_author_id_fkey"
            columns: ["author_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "government_legislation_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "government_legislation_parent_legislation_id_fkey"
            columns: ["parent_legislation_id"]
            isOneToOne: false
            referencedRelation: "government_legislation"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "government_legislation_repealed_by_legislation_id_fkey"
            columns: ["repealed_by_legislation_id"]
            isOneToOne: false
            referencedRelation: "government_legislation"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "government_legislation_sponsor_position_id_fkey"
            columns: ["sponsor_position_id"]
            isOneToOne: false
            referencedRelation: "government_positions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "government_legislation_vetoed_by_id_fkey"
            columns: ["vetoed_by_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      government_legislation_comments: {
        Row: {
          content: string
          created_at: string
          id: number
          legislation_id: number
          organization_id: string
          user_id: number
        }
        Insert: {
          content: string
          created_at?: string
          id?: never
          legislation_id: number
          organization_id: string
          user_id: number
        }
        Update: {
          content?: string
          created_at?: string
          id?: never
          legislation_id?: number
          organization_id?: string
          user_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "government_legislation_comments_legislation_id_fkey"
            columns: ["legislation_id"]
            isOneToOne: false
            referencedRelation: "government_legislation"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "government_legislation_comments_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "government_legislation_comments_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      government_legislation_votes: {
        Row: {
          cast_at: string
          id: number
          legislation_id: number
          organization_id: string
          position_id: number
          user_id: number
          vote: string
        }
        Insert: {
          cast_at?: string
          id?: never
          legislation_id: number
          organization_id: string
          position_id: number
          user_id: number
          vote: string
        }
        Update: {
          cast_at?: string
          id?: never
          legislation_id?: number
          organization_id?: string
          position_id?: number
          user_id?: number
          vote?: string
        }
        Relationships: [
          {
            foreignKeyName: "government_legislation_votes_legislation_id_fkey"
            columns: ["legislation_id"]
            isOneToOne: false
            referencedRelation: "government_legislation"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "government_legislation_votes_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "government_legislation_votes_position_id_fkey"
            columns: ["position_id"]
            isOneToOne: false
            referencedRelation: "government_positions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "government_legislation_votes_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      government_motion_voter_registry: {
        Row: {
          id: number
          motion_id: number
          organization_id: string
          user_id: number
          voted_at: string
        }
        Insert: {
          id?: never
          motion_id: number
          organization_id: string
          user_id: number
          voted_at?: string
        }
        Update: {
          id?: never
          motion_id?: number
          organization_id?: string
          user_id?: number
          voted_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "government_motion_voter_registry_motion_id_fkey"
            columns: ["motion_id"]
            isOneToOne: false
            referencedRelation: "government_motions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "government_motion_voter_registry_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "government_motion_voter_registry_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      government_motion_votes: {
        Row: {
          cast_at: string
          id: number
          motion_id: number
          organization_id: string
          user_id: number | null
          vote: string
          voter_hash: string | null
        }
        Insert: {
          cast_at?: string
          id?: never
          motion_id: number
          organization_id: string
          user_id?: number | null
          vote: string
          voter_hash?: string | null
        }
        Update: {
          cast_at?: string
          id?: never
          motion_id?: number
          organization_id?: string
          user_id?: number | null
          vote?: string
          voter_hash?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "government_motion_votes_motion_id_fkey"
            columns: ["motion_id"]
            isOneToOne: false
            referencedRelation: "government_motions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "government_motion_votes_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "government_motion_votes_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      government_motions: {
        Row: {
          closes_at: string | null
          concluded_at: string | null
          concluded_by: string | null
          created_at: string
          created_by_id: number
          description: string | null
          flag_told_at: string | null
          flagged_at: string | null
          id: number
          is_secret_ballot: boolean
          organization_id: string
          restricted_to_position_ids: number[] | null
          status: string
          title: string
          updated_at: string
          votes_abstain: number
          votes_against: number
          votes_for: number
          voting_end: string | null
          voting_start: string | null
        }
        Insert: {
          closes_at?: string | null
          concluded_at?: string | null
          concluded_by?: string | null
          created_at?: string
          created_by_id: number
          description?: string | null
          flag_told_at?: string | null
          flagged_at?: string | null
          id?: never
          is_secret_ballot?: boolean
          organization_id: string
          restricted_to_position_ids?: number[] | null
          status?: string
          title: string
          updated_at?: string
          votes_abstain?: number
          votes_against?: number
          votes_for?: number
          voting_end?: string | null
          voting_start?: string | null
        }
        Update: {
          closes_at?: string | null
          concluded_at?: string | null
          concluded_by?: string | null
          created_at?: string
          created_by_id?: number
          description?: string | null
          flag_told_at?: string | null
          flagged_at?: string | null
          id?: never
          is_secret_ballot?: boolean
          organization_id?: string
          restricted_to_position_ids?: number[] | null
          status?: string
          title?: string
          updated_at?: string
          votes_abstain?: number
          votes_against?: number
          votes_for?: number
          voting_end?: string | null
          voting_start?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "government_motions_created_by_id_fkey"
            columns: ["created_by_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "government_motions_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      government_order_scopes: {
        Row: {
          created_at: string
          id: number
          order_id: string
          organization_id: string
          unit_id: number | null
          unit_label: string
        }
        Insert: {
          created_at?: string
          id?: never
          order_id: string
          organization_id: string
          unit_id?: number | null
          unit_label: string
        }
        Update: {
          created_at?: string
          id?: never
          order_id?: string
          organization_id?: string
          unit_id?: number | null
          unit_label?: string
        }
        Relationships: [
          {
            foreignKeyName: "government_order_scopes_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "government_orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "government_order_scopes_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "government_order_scopes_unit_id_fkey"
            columns: ["unit_id"]
            isOneToOne: false
            referencedRelation: "units"
            referencedColumns: ["id"]
          },
        ]
      }
      government_orders: {
        Row: {
          applies_to_all: boolean
          body: string
          created_at: string
          effective_at: string | null
          expires_at: string | null
          id: string
          issued_at: string | null
          issuer_position_id: number
          issuer_user_id: number
          number: string | null
          organization_id: string
          preamble: string | null
          rationale: string | null
          related_bill_id: number | null
          related_legislation_id: string | null
          revoked_at: string | null
          revoked_by_position_id: number | null
          revoked_by_user_id: number | null
          revoked_reason: string | null
          status: string
          title: string
          updated_at: string
        }
        Insert: {
          applies_to_all?: boolean
          body: string
          created_at?: string
          effective_at?: string | null
          expires_at?: string | null
          id?: string
          issued_at?: string | null
          issuer_position_id: number
          issuer_user_id: number
          number?: string | null
          organization_id: string
          preamble?: string | null
          rationale?: string | null
          related_bill_id?: number | null
          related_legislation_id?: string | null
          revoked_at?: string | null
          revoked_by_position_id?: number | null
          revoked_by_user_id?: number | null
          revoked_reason?: string | null
          status?: string
          title: string
          updated_at?: string
        }
        Update: {
          applies_to_all?: boolean
          body?: string
          created_at?: string
          effective_at?: string | null
          expires_at?: string | null
          id?: string
          issued_at?: string | null
          issuer_position_id?: number
          issuer_user_id?: number
          number?: string | null
          organization_id?: string
          preamble?: string | null
          rationale?: string | null
          related_bill_id?: number | null
          related_legislation_id?: string | null
          revoked_at?: string | null
          revoked_by_position_id?: number | null
          revoked_by_user_id?: number | null
          revoked_reason?: string | null
          status?: string
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "government_orders_issuer_position_id_fkey"
            columns: ["issuer_position_id"]
            isOneToOne: false
            referencedRelation: "government_positions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "government_orders_issuer_user_id_fkey"
            columns: ["issuer_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "government_orders_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "government_orders_related_bill_id_fkey"
            columns: ["related_bill_id"]
            isOneToOne: false
            referencedRelation: "government_legislation"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "government_orders_revoked_by_position_id_fkey"
            columns: ["revoked_by_position_id"]
            isOneToOne: false
            referencedRelation: "government_positions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "government_orders_revoked_by_user_id_fkey"
            columns: ["revoked_by_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      government_position_holders: {
        Row: {
          appointed_by_id: number | null
          created_at: string
          election_id: number | null
          end_reason: string | null
          ended_at: string | null
          id: number
          organization_id: string
          position_id: number
          started_at: string
          term_ends_at: string | null
          term_warned_at: string | null
          user_id: number
        }
        Insert: {
          appointed_by_id?: number | null
          created_at?: string
          election_id?: number | null
          end_reason?: string | null
          ended_at?: string | null
          id?: never
          organization_id: string
          position_id: number
          started_at?: string
          term_ends_at?: string | null
          term_warned_at?: string | null
          user_id: number
        }
        Update: {
          appointed_by_id?: number | null
          created_at?: string
          election_id?: number | null
          end_reason?: string | null
          ended_at?: string | null
          id?: never
          organization_id?: string
          position_id?: number
          started_at?: string
          term_ends_at?: string | null
          term_warned_at?: string | null
          user_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "government_position_holders_appointed_by_id_fkey"
            columns: ["appointed_by_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "government_position_holders_election_id_fkey"
            columns: ["election_id"]
            isOneToOne: false
            referencedRelation: "government_elections"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "government_position_holders_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "government_position_holders_position_id_fkey"
            columns: ["position_id"]
            isOneToOne: false
            referencedRelation: "government_positions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "government_position_holders_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      government_positions: {
        Row: {
          archived_at: string | null
          archived_by_id: number | null
          branch_id: number | null
          can_call_elections: boolean
          can_issue_orders: boolean
          can_judge: boolean
          can_propose_legislation: boolean
          can_veto_legislation: boolean
          can_vote_legislation: boolean
          created_at: string
          description: string | null
          fill_method: string
          icon: string | null
          id: number
          max_holders: number
          name: string
          organization_id: string
          permissions_granted: string[]
          sort_order: number
          term_length_days: number | null
        }
        Insert: {
          archived_at?: string | null
          archived_by_id?: number | null
          branch_id?: number | null
          can_call_elections?: boolean
          can_issue_orders?: boolean
          can_judge?: boolean
          can_propose_legislation?: boolean
          can_veto_legislation?: boolean
          can_vote_legislation?: boolean
          created_at?: string
          description?: string | null
          fill_method?: string
          icon?: string | null
          id?: never
          max_holders?: number
          name: string
          organization_id: string
          permissions_granted?: string[]
          sort_order?: number
          term_length_days?: number | null
        }
        Update: {
          archived_at?: string | null
          archived_by_id?: number | null
          branch_id?: number | null
          can_call_elections?: boolean
          can_issue_orders?: boolean
          can_judge?: boolean
          can_propose_legislation?: boolean
          can_veto_legislation?: boolean
          can_vote_legislation?: boolean
          created_at?: string
          description?: string | null
          fill_method?: string
          icon?: string | null
          id?: never
          max_holders?: number
          name?: string
          organization_id?: string
          permissions_granted?: string[]
          sort_order?: number
          term_length_days?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "government_positions_archived_by_id_fkey"
            columns: ["archived_by_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "government_positions_branch_id_fkey"
            columns: ["branch_id"]
            isOneToOne: false
            referencedRelation: "government_branches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "government_positions_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      help_answer_marks: {
        Row: {
          answer_id: string
          at: string
          build: string
          mark: string
          organization_id: string
          user_id: number
        }
        Insert: {
          answer_id: string
          at?: string
          build: string
          mark: string
          organization_id: string
          user_id: number
        }
        Update: {
          answer_id?: string
          at?: string
          build?: string
          mark?: string
          organization_id?: string
          user_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "help_answer_marks_member_fkey"
            columns: ["organization_id", "user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "help_answer_marks_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      hr_application_logs: {
        Row: {
          action_type: string
          application_id: string
          created_at: string
          edited_at: string | null
          entry_kind: string
          id: string
          internal: boolean
          link_id: string | null
          link_source: string | null
          message: string
          named_user_ids: number[] | null
          organization_id: string
          statement_by_user_id: number | null
          user_id: number | null
        }
        Insert: {
          action_type: string
          application_id: string
          created_at?: string
          edited_at?: string | null
          entry_kind?: string
          id?: string
          internal?: boolean
          link_id?: string | null
          link_source?: string | null
          message: string
          named_user_ids?: number[] | null
          organization_id: string
          statement_by_user_id?: number | null
          user_id?: number | null
        }
        Update: {
          action_type?: string
          application_id?: string
          created_at?: string
          edited_at?: string | null
          entry_kind?: string
          id?: string
          internal?: boolean
          link_id?: string | null
          link_source?: string | null
          message?: string
          named_user_ids?: number[] | null
          organization_id?: string
          statement_by_user_id?: number | null
          user_id?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "hr_application_logs_case_fkey"
            columns: ["organization_id", "application_id"]
            isOneToOne: false
            referencedRelation: "hr_applications"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "hr_application_logs_statement_by_fkey"
            columns: ["organization_id", "statement_by_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "hr_application_logs_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      hr_applications: {
        Row: {
          applicant_discord_id: string
          applicant_name: string
          assigned_recruiter_id: number | null
          ban_id: number | null
          claimed_at: string | null
          complainant_user_id: number | null
          complainant_withheld: boolean
          court_from_stage: string | null
          created_at: string
          decided_at: string | null
          decided_by: number | null
          id: string
          internal: boolean
          kind: string
          ladder_stage: string | null
          linked_user_id: number | null
          match_met: number | null
          match_total: number | null
          notes: string | null
          organization_id: string
          origin: string | null
          origin_id: string | null
          outcome: string | null
          outcome_reason: string | null
          outcome_shown: string | null
          reapply_after: string | null
          referral_source: string | null
          rsi_handle: string
          sensitivity: string
          source: string | null
          sponsor_user_id: number | null
          sponsorship: string
          stage_due_at: string | null
          stage_entered_at: string | null
          stage_id: string | null
          status: Database["public"]["Enums"]["application_status"] | null
          subject_user_id: number | null
          updated_at: string
          vacancy_id: string | null
          vetting_data: Json | null
        }
        Insert: {
          applicant_discord_id: string
          applicant_name: string
          assigned_recruiter_id?: number | null
          ban_id?: number | null
          claimed_at?: string | null
          complainant_user_id?: number | null
          complainant_withheld?: boolean
          court_from_stage?: string | null
          created_at?: string
          decided_at?: string | null
          decided_by?: number | null
          id?: string
          internal?: boolean
          kind: string
          ladder_stage?: string | null
          linked_user_id?: number | null
          match_met?: number | null
          match_total?: number | null
          notes?: string | null
          organization_id: string
          origin?: string | null
          origin_id?: string | null
          outcome?: string | null
          outcome_reason?: string | null
          outcome_shown?: string | null
          reapply_after?: string | null
          referral_source?: string | null
          rsi_handle: string
          sensitivity?: string
          source?: string | null
          sponsor_user_id?: number | null
          sponsorship?: string
          stage_due_at?: string | null
          stage_entered_at?: string | null
          stage_id?: string | null
          status?: Database["public"]["Enums"]["application_status"] | null
          subject_user_id?: number | null
          updated_at?: string
          vacancy_id?: string | null
          vetting_data?: Json | null
        }
        Update: {
          applicant_discord_id?: string
          applicant_name?: string
          assigned_recruiter_id?: number | null
          ban_id?: number | null
          claimed_at?: string | null
          complainant_user_id?: number | null
          complainant_withheld?: boolean
          court_from_stage?: string | null
          created_at?: string
          decided_at?: string | null
          decided_by?: number | null
          id?: string
          internal?: boolean
          kind?: string
          ladder_stage?: string | null
          linked_user_id?: number | null
          match_met?: number | null
          match_total?: number | null
          notes?: string | null
          organization_id?: string
          origin?: string | null
          origin_id?: string | null
          outcome?: string | null
          outcome_reason?: string | null
          outcome_shown?: string | null
          reapply_after?: string | null
          referral_source?: string | null
          rsi_handle?: string
          sensitivity?: string
          source?: string | null
          sponsor_user_id?: number | null
          sponsorship?: string
          stage_due_at?: string | null
          stage_entered_at?: string | null
          stage_id?: string | null
          status?: Database["public"]["Enums"]["application_status"] | null
          subject_user_id?: number | null
          updated_at?: string
          vacancy_id?: string | null
          vetting_data?: Json | null
        }
        Relationships: [
          {
            foreignKeyName: "hr_applications_assigned_recruiter_id_fkey"
            columns: ["assigned_recruiter_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "hr_applications_ban_fkey"
            columns: ["organization_id", "ban_id"]
            isOneToOne: false
            referencedRelation: "organization_bans"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "hr_applications_complainant_fkey"
            columns: ["organization_id", "complainant_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "hr_applications_decided_by_fkey"
            columns: ["decided_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "hr_applications_linked_user_id_fkey"
            columns: ["linked_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "hr_applications_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "hr_applications_sponsor_fkey"
            columns: ["organization_id", "sponsor_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "hr_applications_stage_fkey"
            columns: ["organization_id", "stage_id"]
            isOneToOne: false
            referencedRelation: "hr_pipeline_stages"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "hr_applications_subject_fkey"
            columns: ["organization_id", "subject_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "hr_applications_vacancy_fkey"
            columns: ["organization_id", "vacancy_id"]
            isOneToOne: false
            referencedRelation: "hr_job_postings"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      hr_case_access: {
        Row: {
          added_at: string
          added_by: number | null
          added_reason: string | null
          can_write: boolean
          case_id: string
          id: string
          organization_id: string
          removed_at: string | null
          removed_by: number | null
          removed_reason: string | null
          user_id: number
        }
        Insert: {
          added_at?: string
          added_by?: number | null
          added_reason?: string | null
          can_write?: boolean
          case_id: string
          id?: string
          organization_id: string
          removed_at?: string | null
          removed_by?: number | null
          removed_reason?: string | null
          user_id: number
        }
        Update: {
          added_at?: string
          added_by?: number | null
          added_reason?: string | null
          can_write?: boolean
          case_id?: string
          id?: string
          organization_id?: string
          removed_at?: string | null
          removed_by?: number | null
          removed_reason?: string | null
          user_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "hr_case_access_added_by_fkey"
            columns: ["added_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "hr_case_access_case_fkey"
            columns: ["organization_id", "case_id"]
            isOneToOne: false
            referencedRelation: "hr_applications"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "hr_case_access_member_fkey"
            columns: ["organization_id", "user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "hr_case_access_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "hr_case_access_removed_by_fkey"
            columns: ["removed_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      hr_case_glass: {
        Row: {
          actor_id: number | null
          case_id: string
          created_at: string
          id: string
          organization_id: string
          reason: string
        }
        Insert: {
          actor_id?: number | null
          case_id: string
          created_at?: string
          id?: string
          organization_id: string
          reason: string
        }
        Update: {
          actor_id?: number | null
          case_id?: string
          created_at?: string
          id?: string
          organization_id?: string
          reason?: string
        }
        Relationships: [
          {
            foreignKeyName: "hr_case_glass_actor_id_fkey"
            columns: ["actor_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "hr_case_glass_case_fkey"
            columns: ["organization_id", "case_id"]
            isOneToOne: false
            referencedRelation: "hr_applications"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "hr_case_glass_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      hr_case_overrides: {
        Row: {
          case_id: string
          created_at: string
          id: string
          organization_id: string
          reason: string
          user_id: number | null
        }
        Insert: {
          case_id: string
          created_at?: string
          id?: string
          organization_id: string
          reason: string
          user_id?: number | null
        }
        Update: {
          case_id?: string
          created_at?: string
          id?: string
          organization_id?: string
          reason?: string
          user_id?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "hr_case_overrides_case_fkey"
            columns: ["organization_id", "case_id"]
            isOneToOne: false
            referencedRelation: "hr_applications"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "hr_case_overrides_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "hr_case_overrides_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      hr_interview_panel: {
        Row: {
          created_at: string
          id: number
          interview_id: string
          user_id: number
        }
        Insert: {
          created_at?: string
          id?: number
          interview_id: string
          user_id: number
        }
        Update: {
          created_at?: string
          id?: number
          interview_id?: string
          user_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "hr_interview_panel_interview_id_fkey"
            columns: ["interview_id"]
            isOneToOne: false
            referencedRelation: "hr_interviews"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "hr_interview_panel_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      hr_interview_questions: {
        Row: {
          id: number
          order_index: number
          question_text: string
          template_id: number | null
        }
        Insert: {
          id?: number
          order_index: number
          question_text: string
          template_id?: number | null
        }
        Update: {
          id?: number
          order_index?: number
          question_text?: string
          template_id?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "hr_interview_questions_template_id_fkey"
            columns: ["template_id"]
            isOneToOne: false
            referencedRelation: "hr_interview_templates"
            referencedColumns: ["id"]
          },
        ]
      }
      hr_interview_responses: {
        Row: {
          id: number
          interview_id: string | null
          question_id: number | null
          response_body: string | null
          score: number | null
          scorer_id: number | null
          updated_at: string
        }
        Insert: {
          id?: number
          interview_id?: string | null
          question_id?: number | null
          response_body?: string | null
          score?: number | null
          scorer_id?: number | null
          updated_at?: string
        }
        Update: {
          id?: number
          interview_id?: string | null
          question_id?: number | null
          response_body?: string | null
          score?: number | null
          scorer_id?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "hr_interview_responses_interview_id_fkey"
            columns: ["interview_id"]
            isOneToOne: false
            referencedRelation: "hr_interviews"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "hr_interview_responses_question_id_fkey"
            columns: ["question_id"]
            isOneToOne: false
            referencedRelation: "hr_interview_questions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "hr_interview_responses_scorer_id_fkey"
            columns: ["scorer_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      hr_interview_templates: {
        Row: {
          description: string | null
          id: number
          name: string
          organization_id: string
          updated_at: string
        }
        Insert: {
          description?: string | null
          id?: number
          name: string
          organization_id: string
          updated_at?: string
        }
        Update: {
          description?: string | null
          id?: number
          name?: string
          organization_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "hr_interview_templates_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      hr_interviews: {
        Row: {
          application_id: string | null
          completed_at: string | null
          final_score: number | null
          id: string
          interviewer_id: number | null
          is_recommended: boolean | null
          overall_notes: string | null
          scheduled_at: string | null
          status: string | null
          template_id: number | null
          updated_at: string
        }
        Insert: {
          application_id?: string | null
          completed_at?: string | null
          final_score?: number | null
          id?: string
          interviewer_id?: number | null
          is_recommended?: boolean | null
          overall_notes?: string | null
          scheduled_at?: string | null
          status?: string | null
          template_id?: number | null
          updated_at?: string
        }
        Update: {
          application_id?: string | null
          completed_at?: string | null
          final_score?: number | null
          id?: string
          interviewer_id?: number | null
          is_recommended?: boolean | null
          overall_notes?: string | null
          scheduled_at?: string | null
          status?: string | null
          template_id?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "hr_interviews_application_id_fkey"
            columns: ["application_id"]
            isOneToOne: false
            referencedRelation: "hr_applications"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "hr_interviews_interviewer_id_fkey"
            columns: ["interviewer_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "hr_interviews_template_id_fkey"
            columns: ["template_id"]
            isOneToOne: false
            referencedRelation: "hr_interview_templates"
            referencedColumns: ["id"]
          },
        ]
      }
      hr_job_applications: {
        Row: {
          applicant_id: number | null
          created_at: string
          id: string
          job_id: string | null
          statement: string | null
          status: string | null
        }
        Insert: {
          applicant_id?: number | null
          created_at?: string
          id?: string
          job_id?: string | null
          statement?: string | null
          status?: string | null
        }
        Update: {
          applicant_id?: number | null
          created_at?: string
          id?: string
          job_id?: string | null
          statement?: string | null
          status?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "hr_job_applications_applicant_id_fkey"
            columns: ["applicant_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "hr_job_applications_job_id_fkey"
            columns: ["job_id"]
            isOneToOne: false
            referencedRelation: "hr_job_postings"
            referencedColumns: ["id"]
          },
        ]
      }
      hr_job_postings: {
        Row: {
          closes_at: string | null
          commitment: string | null
          created_at: string
          created_by_id: number | null
          department: string
          description: string
          id: string
          mode: string
          organization_id: string
          position_id: number | null
          reader_label: string | null
          requirements: string[]
          seats: number | null
          status: Database["public"]["Enums"]["job_posting_status"]
          title: string
          updated_at: string
        }
        Insert: {
          closes_at?: string | null
          commitment?: string | null
          created_at?: string
          created_by_id?: number | null
          department: string
          description: string
          id?: string
          mode?: string
          organization_id: string
          position_id?: number | null
          reader_label?: string | null
          requirements?: string[]
          seats?: number | null
          status?: Database["public"]["Enums"]["job_posting_status"]
          title: string
          updated_at?: string
        }
        Update: {
          closes_at?: string | null
          commitment?: string | null
          created_at?: string
          created_by_id?: number | null
          department?: string
          description?: string
          id?: string
          mode?: string
          organization_id?: string
          position_id?: number | null
          reader_label?: string | null
          requirements?: string[]
          seats?: number | null
          status?: Database["public"]["Enums"]["job_posting_status"]
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "hr_job_postings_created_by_id_fkey"
            columns: ["created_by_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "hr_job_postings_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "hr_job_postings_position_id_fkey"
            columns: ["position_id"]
            isOneToOne: false
            referencedRelation: "personnel_positions"
            referencedColumns: ["id"]
          },
        ]
      }
      hr_onboarding_checklist_items: {
        Row: {
          archived_at: string | null
          created_at: string
          id: string
          label: string
          organization_id: string
          position: number
        }
        Insert: {
          archived_at?: string | null
          created_at?: string
          id?: string
          label: string
          organization_id: string
          position?: number
        }
        Update: {
          archived_at?: string | null
          created_at?: string
          id?: string
          label?: string
          organization_id?: string
          position?: number
        }
        Relationships: [
          {
            foreignKeyName: "hr_onboarding_checklist_items_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      hr_onboarding_ticks: {
        Row: {
          id: string
          item_id: string
          organization_id: string
          ticked_at: string
          ticked_by: number | null
          track_id: string
        }
        Insert: {
          id?: string
          item_id: string
          organization_id: string
          ticked_at?: string
          ticked_by?: number | null
          track_id: string
        }
        Update: {
          id?: string
          item_id?: string
          organization_id?: string
          ticked_at?: string
          ticked_by?: number | null
          track_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "hr_onboarding_ticks_item_fkey"
            columns: ["organization_id", "item_id"]
            isOneToOne: false
            referencedRelation: "hr_onboarding_checklist_items"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "hr_onboarding_ticks_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "hr_onboarding_ticks_ticked_by_fkey"
            columns: ["ticked_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "hr_onboarding_ticks_track_fkey"
            columns: ["organization_id", "track_id"]
            isOneToOne: false
            referencedRelation: "hr_onboarding_tracks"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      hr_onboarding_tracks: {
        Row: {
          accepted_at: string
          case_id: string | null
          created_at: string
          ends_at: string | null
          extended_at: string | null
          extended_by: number | null
          extension_reason: string | null
          id: string
          organization_id: string
          sponsor_set_at: string | null
          sponsor_set_by: number | null
          sponsor_user_id: number | null
          sponsor_word: string | null
          sponsor_word_at: string | null
          started_at: string | null
          started_by: number | null
          user_id: number
          verdict: string | null
          verdict_at: string | null
          verdict_by: number | null
          verdict_reason: string | null
        }
        Insert: {
          accepted_at?: string
          case_id?: string | null
          created_at?: string
          ends_at?: string | null
          extended_at?: string | null
          extended_by?: number | null
          extension_reason?: string | null
          id?: string
          organization_id: string
          sponsor_set_at?: string | null
          sponsor_set_by?: number | null
          sponsor_user_id?: number | null
          sponsor_word?: string | null
          sponsor_word_at?: string | null
          started_at?: string | null
          started_by?: number | null
          user_id: number
          verdict?: string | null
          verdict_at?: string | null
          verdict_by?: number | null
          verdict_reason?: string | null
        }
        Update: {
          accepted_at?: string
          case_id?: string | null
          created_at?: string
          ends_at?: string | null
          extended_at?: string | null
          extended_by?: number | null
          extension_reason?: string | null
          id?: string
          organization_id?: string
          sponsor_set_at?: string | null
          sponsor_set_by?: number | null
          sponsor_user_id?: number | null
          sponsor_word?: string | null
          sponsor_word_at?: string | null
          started_at?: string | null
          started_by?: number | null
          user_id?: number
          verdict?: string | null
          verdict_at?: string | null
          verdict_by?: number | null
          verdict_reason?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "hr_onboarding_tracks_case_fkey"
            columns: ["organization_id", "case_id"]
            isOneToOne: false
            referencedRelation: "hr_applications"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "hr_onboarding_tracks_extended_by_fkey"
            columns: ["extended_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "hr_onboarding_tracks_member_fkey"
            columns: ["organization_id", "user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "hr_onboarding_tracks_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "hr_onboarding_tracks_sponsor_fkey"
            columns: ["organization_id", "sponsor_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "hr_onboarding_tracks_sponsor_set_by_fkey"
            columns: ["sponsor_set_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "hr_onboarding_tracks_started_by_fkey"
            columns: ["started_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "hr_onboarding_tracks_verdict_by_fkey"
            columns: ["verdict_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      hr_pipeline_stages: {
        Row: {
          created_at: string
          due_days: number | null
          id: string
          name: string
          organization_id: string
          position: number
          stage_type: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          due_days?: number | null
          id?: string
          name: string
          organization_id: string
          position: number
          stage_type: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          due_days?: number | null
          id?: string
          name?: string
          organization_id?: string
          position?: number
          stage_type?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "hr_pipeline_stages_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      hr_settings: {
        Row: {
          case_sla_days: number
          decline_cooldown_days: number
          default_tier_application: string
          default_tier_ban_appeal: string
          default_tier_conduct: string
          default_tier_transfer: string
          default_tier_vetting: string
          openings_model: string
          organization_id: string
          pipeline_version: number
          probation_days: number
          sponsorship_mode: string
          updated_at: string
          updated_by: number | null
          version: number
        }
        Insert: {
          case_sla_days?: number
          decline_cooldown_days?: number
          default_tier_application?: string
          default_tier_ban_appeal?: string
          default_tier_conduct?: string
          default_tier_transfer?: string
          default_tier_vetting?: string
          openings_model?: string
          organization_id: string
          pipeline_version?: number
          probation_days?: number
          sponsorship_mode?: string
          updated_at?: string
          updated_by?: number | null
          version?: number
        }
        Update: {
          case_sla_days?: number
          decline_cooldown_days?: number
          default_tier_application?: string
          default_tier_ban_appeal?: string
          default_tier_conduct?: string
          default_tier_transfer?: string
          default_tier_vetting?: string
          openings_model?: string
          organization_id?: string
          pipeline_version?: number
          probation_days?: number
          sponsorship_mode?: string
          updated_at?: string
          updated_by?: number | null
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "hr_settings_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: true
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "hr_settings_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      hr_transfer_requests: {
        Row: {
          admin_notes: string | null
          case_id: string | null
          created_at: string
          current_unit_id: number | null
          gaining_answer: string | null
          gaining_at: string | null
          gaining_by: number | null
          gaining_by_hr: boolean
          gaining_reason: string | null
          id: string
          losing_answer: string | null
          losing_at: string | null
          losing_by: number | null
          losing_by_hr: boolean
          losing_reason: string | null
          organization_id: string
          reason: string
          status: Database["public"]["Enums"]["transfer_request_status"] | null
          target_unit_id: number | null
          updated_at: string | null
          user_id: number | null
        }
        Insert: {
          admin_notes?: string | null
          case_id?: string | null
          created_at?: string
          current_unit_id?: number | null
          gaining_answer?: string | null
          gaining_at?: string | null
          gaining_by?: number | null
          gaining_by_hr?: boolean
          gaining_reason?: string | null
          id?: string
          losing_answer?: string | null
          losing_at?: string | null
          losing_by?: number | null
          losing_by_hr?: boolean
          losing_reason?: string | null
          organization_id: string
          reason: string
          status?: Database["public"]["Enums"]["transfer_request_status"] | null
          target_unit_id?: number | null
          updated_at?: string | null
          user_id?: number | null
        }
        Update: {
          admin_notes?: string | null
          case_id?: string | null
          created_at?: string
          current_unit_id?: number | null
          gaining_answer?: string | null
          gaining_at?: string | null
          gaining_by?: number | null
          gaining_by_hr?: boolean
          gaining_reason?: string | null
          id?: string
          losing_answer?: string | null
          losing_at?: string | null
          losing_by?: number | null
          losing_by_hr?: boolean
          losing_reason?: string | null
          organization_id?: string
          reason?: string
          status?: Database["public"]["Enums"]["transfer_request_status"] | null
          target_unit_id?: number | null
          updated_at?: string | null
          user_id?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "hr_transfer_requests_case_fkey"
            columns: ["organization_id", "case_id"]
            isOneToOne: false
            referencedRelation: "hr_applications"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "hr_transfer_requests_current_unit_id_fkey"
            columns: ["current_unit_id"]
            isOneToOne: false
            referencedRelation: "units"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "hr_transfer_requests_gaining_by_fkey"
            columns: ["gaining_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "hr_transfer_requests_losing_by_fkey"
            columns: ["losing_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "hr_transfer_requests_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "hr_transfer_requests_target_unit_id_fkey"
            columns: ["target_unit_id"]
            isOneToOne: false
            referencedRelation: "units"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "hr_transfer_requests_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      intel_ai_reads: {
        Row: {
          generated_at: string
          generated_by: number | null
          id: string
          model: string
          organization_id: string
          subject_id: string
          summary: string
          used_markers: number[]
          used_max_level: number
        }
        Insert: {
          generated_at?: string
          generated_by?: number | null
          id?: string
          model: string
          organization_id: string
          subject_id: string
          summary: string
          used_markers?: number[]
          used_max_level?: number
        }
        Update: {
          generated_at?: string
          generated_by?: number | null
          id?: string
          model?: string
          organization_id?: string
          subject_id?: string
          summary?: string
          used_markers?: number[]
          used_max_level?: number
        }
        Relationships: [
          {
            foreignKeyName: "intel_ai_reads_generated_by_fkey"
            columns: ["generated_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "intel_ai_reads_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "intel_ai_reads_subject_fkey"
            columns: ["organization_id", "subject_id"]
            isOneToOne: false
            referencedRelation: "intel_subjects"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      intel_bulletin_limiting_markers: {
        Row: {
          bulletin_id: string
          marker_id: number
        }
        Insert: {
          bulletin_id: string
          marker_id: number
        }
        Update: {
          bulletin_id?: string
          marker_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "intel_bulletin_limiting_markers_bulletin_id_fkey"
            columns: ["bulletin_id"]
            isOneToOne: false
            referencedRelation: "intel_bulletins"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "intel_bulletin_limiting_markers_marker_id_fkey"
            columns: ["marker_id"]
            isOneToOne: false
            referencedRelation: "security_limiting_markers"
            referencedColumns: ["id"]
          },
        ]
      }
      intel_bulletins: {
        Row: {
          body: string
          classification_level: number
          created_at: string
          created_by_id: number | null
          duration_minutes: number
          expires_at: string
          filed_at: string | null
          id: string
          indefinite_flagged_at: string | null
          last_renewed_at: string | null
          last_renewed_by: number | null
          location: string | null
          organization_id: string
          renewals: number
          renewals_unsighted: number
          shared_with_allies: boolean | null
          source_bulletin_id: string | null
          source_feed_id: string | null
          source_organization_id: string | null
          source_organization_name: string | null
          subject_handle: string | null
          subject_id: string | null
          subject_kind: string | null
          threat_level: string
          title: string
        }
        Insert: {
          body: string
          classification_level?: number
          created_at?: string
          created_by_id?: number | null
          duration_minutes?: number
          expires_at: string
          filed_at?: string | null
          id?: string
          indefinite_flagged_at?: string | null
          last_renewed_at?: string | null
          last_renewed_by?: number | null
          location?: string | null
          organization_id: string
          renewals?: number
          renewals_unsighted?: number
          shared_with_allies?: boolean | null
          source_bulletin_id?: string | null
          source_feed_id?: string | null
          source_organization_id?: string | null
          source_organization_name?: string | null
          subject_handle?: string | null
          subject_id?: string | null
          subject_kind?: string | null
          threat_level?: string
          title: string
        }
        Update: {
          body?: string
          classification_level?: number
          created_at?: string
          created_by_id?: number | null
          duration_minutes?: number
          expires_at?: string
          filed_at?: string | null
          id?: string
          indefinite_flagged_at?: string | null
          last_renewed_at?: string | null
          last_renewed_by?: number | null
          location?: string | null
          organization_id?: string
          renewals?: number
          renewals_unsighted?: number
          shared_with_allies?: boolean | null
          source_bulletin_id?: string | null
          source_feed_id?: string | null
          source_organization_id?: string | null
          source_organization_name?: string | null
          subject_handle?: string | null
          subject_id?: string | null
          subject_kind?: string | null
          threat_level?: string
          title?: string
        }
        Relationships: [
          {
            foreignKeyName: "intel_bulletins_created_by_id_fkey"
            columns: ["created_by_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "intel_bulletins_last_renewed_by_fkey"
            columns: ["last_renewed_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "intel_bulletins_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "intel_bulletins_source_bulletin_id_fkey"
            columns: ["source_bulletin_id"]
            isOneToOne: false
            referencedRelation: "intel_bulletins"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "intel_bulletins_source_feed_fkey"
            columns: ["organization_id", "source_feed_id"]
            isOneToOne: false
            referencedRelation: "trusted_intel_feeds"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "intel_bulletins_source_organization_id_fkey"
            columns: ["source_organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "intel_bulletins_subject_fkey"
            columns: ["organization_id", "subject_id"]
            isOneToOne: false
            referencedRelation: "intel_subjects"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      intel_clock: {
        Row: {
          created_at: string
          decay_floor: string
          organization_id: string
        }
        Insert: {
          created_at?: string
          decay_floor: string
          organization_id: string
        }
        Update: {
          created_at?: string
          decay_floor?: string
          organization_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "intel_clock_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: true
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      intel_collection_tasks: {
        Row: {
          classification_level: number
          closed_at: string | null
          closed_by: number | null
          closed_reason: string | null
          detail: string | null
          id: string
          organization_id: string
          platform_location_id: number | null
          posted_at: string
          posted_by: number | null
          priority: string
          question: string
          subject_id: string | null
          window_ends_at: string | null
          window_starts_at: string
        }
        Insert: {
          classification_level?: number
          closed_at?: string | null
          closed_by?: number | null
          closed_reason?: string | null
          detail?: string | null
          id?: string
          organization_id: string
          platform_location_id?: number | null
          posted_at?: string
          posted_by?: number | null
          priority?: string
          question: string
          subject_id?: string | null
          window_ends_at?: string | null
          window_starts_at?: string
        }
        Update: {
          classification_level?: number
          closed_at?: string | null
          closed_by?: number | null
          closed_reason?: string | null
          detail?: string | null
          id?: string
          organization_id?: string
          platform_location_id?: number | null
          posted_at?: string
          posted_by?: number | null
          priority?: string
          question?: string
          subject_id?: string | null
          window_ends_at?: string | null
          window_starts_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "intel_collection_tasks_closed_by_fkey"
            columns: ["closed_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "intel_collection_tasks_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "intel_collection_tasks_platform_location_id_fkey"
            columns: ["platform_location_id"]
            isOneToOne: false
            referencedRelation: "platform_locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "intel_collection_tasks_posted_by_fkey"
            columns: ["posted_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "intel_collection_tasks_subject_fkey"
            columns: ["organization_id", "subject_id"]
            isOneToOne: false
            referencedRelation: "intel_subjects"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      intel_eyes_requests: {
        Row: {
          answer_task_id: string | null
          answered_at: string | null
          answered_by: number | null
          asked_at: string
          asked_by: number | null
          dismissed_at: string | null
          dismissed_by: number | null
          id: string
          note: string
          organization_id: string
          subject_id: string
        }
        Insert: {
          answer_task_id?: string | null
          answered_at?: string | null
          answered_by?: number | null
          asked_at?: string
          asked_by?: number | null
          dismissed_at?: string | null
          dismissed_by?: number | null
          id?: string
          note: string
          organization_id: string
          subject_id: string
        }
        Update: {
          answer_task_id?: string | null
          answered_at?: string | null
          answered_by?: number | null
          asked_at?: string
          asked_by?: number | null
          dismissed_at?: string | null
          dismissed_by?: number | null
          id?: string
          note?: string
          organization_id?: string
          subject_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "intel_eyes_requests_answered_by_fkey"
            columns: ["answered_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "intel_eyes_requests_asked_by_fkey"
            columns: ["asked_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "intel_eyes_requests_dismissed_by_fkey"
            columns: ["dismissed_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "intel_eyes_requests_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "intel_eyes_requests_subject_fkey"
            columns: ["organization_id", "subject_id"]
            isOneToOne: false
            referencedRelation: "intel_subjects"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "intel_eyes_requests_task_fkey"
            columns: ["organization_id", "answer_task_id"]
            isOneToOne: false
            referencedRelation: "intel_collection_tasks"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      intel_report_limiting_markers: {
        Row: {
          marker_id: number
          report_id: string
        }
        Insert: {
          marker_id: number
          report_id: string
        }
        Update: {
          marker_id?: number
          report_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "intel_report_limiting_markers_marker_id_fkey"
            columns: ["marker_id"]
            isOneToOne: false
            referencedRelation: "security_limiting_markers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "intel_report_limiting_markers_report_id_fkey"
            columns: ["report_id"]
            isOneToOne: false
            referencedRelation: "intel_reports"
            referencedColumns: ["id"]
          },
        ]
      }
      intel_report_questions: {
        Row: {
          answer: string | null
          answered_at: string | null
          answered_by: number | null
          asked_at: string
          asked_by: number | null
          id: number
          organization_id: string
          question: string
          report_id: string
        }
        Insert: {
          answer?: string | null
          answered_at?: string | null
          answered_by?: number | null
          asked_at?: string
          asked_by?: number | null
          id?: never
          organization_id: string
          question: string
          report_id: string
        }
        Update: {
          answer?: string | null
          answered_at?: string | null
          answered_by?: number | null
          asked_at?: string
          asked_by?: number | null
          id?: never
          organization_id?: string
          question?: string
          report_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "intel_report_questions_answered_by_fkey"
            columns: ["answered_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "intel_report_questions_asked_by_fkey"
            columns: ["asked_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "intel_report_questions_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "intel_report_questions_report_id_fkey"
            columns: ["organization_id", "report_id"]
            isOneToOne: false
            referencedRelation: "intel_reports"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      intel_reports: {
        Row: {
          accepted_at: string | null
          accepted_by: number | null
          affiliated_org: string | null
          arrived_at: string | null
          bulletin_id: string | null
          carried_threat: string | null
          classification_level: number
          created_at: string
          created_by_id: number | null
          ends_at: string | null
          evidence_urls: string[] | null
          external_author: string | null
          external_id: string | null
          id: string
          occurred_at: string | null
          organization_id: string
          origin: string
          place_text: string | null
          platform_location_id: number | null
          record_kind: string
          rejected_at: string | null
          rejected_by: number | null
          rejected_reason: string | null
          request_id: string | null
          review_state: string
          source_feed_id: string | null
          source_organization_id: string | null
          subject_id: string | null
          subject_type: Database["public"]["Enums"]["intel_subject_type"]
          suggested_level: number | null
          summary: string
          sureness: string | null
          tags: string[] | null
          target_id: string
          task_id: string | null
          threat_level: Database["public"]["Enums"]["intel_threat_level"]
          weightless: boolean
          withdrawn_at: string | null
        }
        Insert: {
          accepted_at?: string | null
          accepted_by?: number | null
          affiliated_org?: string | null
          arrived_at?: string | null
          bulletin_id?: string | null
          carried_threat?: string | null
          classification_level?: number
          created_at?: string
          created_by_id?: number | null
          ends_at?: string | null
          evidence_urls?: string[] | null
          external_author?: string | null
          external_id?: string | null
          id?: string
          occurred_at?: string | null
          organization_id: string
          origin?: string
          place_text?: string | null
          platform_location_id?: number | null
          record_kind?: string
          rejected_at?: string | null
          rejected_by?: number | null
          rejected_reason?: string | null
          request_id?: string | null
          review_state?: string
          source_feed_id?: string | null
          source_organization_id?: string | null
          subject_id?: string | null
          subject_type: Database["public"]["Enums"]["intel_subject_type"]
          suggested_level?: number | null
          summary: string
          sureness?: string | null
          tags?: string[] | null
          target_id: string
          task_id?: string | null
          threat_level: Database["public"]["Enums"]["intel_threat_level"]
          weightless?: boolean
          withdrawn_at?: string | null
        }
        Update: {
          accepted_at?: string | null
          accepted_by?: number | null
          affiliated_org?: string | null
          arrived_at?: string | null
          bulletin_id?: string | null
          carried_threat?: string | null
          classification_level?: number
          created_at?: string
          created_by_id?: number | null
          ends_at?: string | null
          evidence_urls?: string[] | null
          external_author?: string | null
          external_id?: string | null
          id?: string
          occurred_at?: string | null
          organization_id?: string
          origin?: string
          place_text?: string | null
          platform_location_id?: number | null
          record_kind?: string
          rejected_at?: string | null
          rejected_by?: number | null
          rejected_reason?: string | null
          request_id?: string | null
          review_state?: string
          source_feed_id?: string | null
          source_organization_id?: string | null
          subject_id?: string | null
          subject_type?: Database["public"]["Enums"]["intel_subject_type"]
          suggested_level?: number | null
          summary?: string
          sureness?: string | null
          tags?: string[] | null
          target_id?: string
          task_id?: string | null
          threat_level?: Database["public"]["Enums"]["intel_threat_level"]
          weightless?: boolean
          withdrawn_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "intel_reports_accepted_by_fkey"
            columns: ["accepted_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "intel_reports_bulletin_id_fkey"
            columns: ["organization_id", "bulletin_id"]
            isOneToOne: false
            referencedRelation: "intel_bulletins"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "intel_reports_created_by_id_fkey"
            columns: ["created_by_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "intel_reports_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "intel_reports_platform_location_id_fkey"
            columns: ["platform_location_id"]
            isOneToOne: false
            referencedRelation: "platform_locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "intel_reports_rejected_by_fkey"
            columns: ["rejected_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "intel_reports_request_id_fkey"
            columns: ["organization_id", "request_id"]
            isOneToOne: false
            referencedRelation: "service_requests"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "intel_reports_source_feed_id_fkey"
            columns: ["source_feed_id"]
            isOneToOne: false
            referencedRelation: "trusted_intel_feeds"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "intel_reports_subject_fkey"
            columns: ["organization_id", "subject_id"]
            isOneToOne: false
            referencedRelation: "intel_subjects"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "intel_reports_task_fkey"
            columns: ["organization_id", "task_id"]
            isOneToOne: false
            referencedRelation: "intel_collection_tasks"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      intel_source_tiers: {
        Row: {
          agreement_at: string | null
          agreement_overlap: number | null
          agreement_rate: number | null
          drift_reason: string | null
          drifted_at: string | null
          feed_id: string | null
          id: string
          organization_id: string
          partner_organization_id: string | null
          set_at: string
          set_by: number | null
          tier: string
        }
        Insert: {
          agreement_at?: string | null
          agreement_overlap?: number | null
          agreement_rate?: number | null
          drift_reason?: string | null
          drifted_at?: string | null
          feed_id?: string | null
          id?: string
          organization_id: string
          partner_organization_id?: string | null
          set_at?: string
          set_by?: number | null
          tier?: string
        }
        Update: {
          agreement_at?: string | null
          agreement_overlap?: number | null
          agreement_rate?: number | null
          drift_reason?: string | null
          drifted_at?: string | null
          feed_id?: string | null
          id?: string
          organization_id?: string
          partner_organization_id?: string | null
          set_at?: string
          set_by?: number | null
          tier?: string
        }
        Relationships: [
          {
            foreignKeyName: "intel_source_tiers_feed_id_fkey"
            columns: ["organization_id", "feed_id"]
            isOneToOne: true
            referencedRelation: "trusted_intel_feeds"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "intel_source_tiers_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "intel_source_tiers_set_by_fkey"
            columns: ["set_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      intel_standing_changes: {
        Row: {
          at: string
          by: number | null
          cause: string
          cause_markers: number[]
          cause_max_level: number
          from_word: string | null
          id: number
          organization_id: string
          subject_id: string
          to_word: string
        }
        Insert: {
          at?: string
          by?: number | null
          cause: string
          cause_markers?: number[]
          cause_max_level?: number
          from_word?: string | null
          id?: never
          organization_id: string
          subject_id: string
          to_word: string
        }
        Update: {
          at?: string
          by?: number | null
          cause?: string
          cause_markers?: number[]
          cause_max_level?: number
          from_word?: string | null
          id?: never
          organization_id?: string
          subject_id?: string
          to_word?: string
        }
        Relationships: [
          {
            foreignKeyName: "intel_standing_changes_by_fkey"
            columns: ["by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "intel_standing_changes_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "intel_standing_changes_subject_fkey"
            columns: ["organization_id", "subject_id"]
            isOneToOne: false
            referencedRelation: "intel_subjects"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      intel_standings: {
        Row: {
          clock_at: string | null
          computed_at: string
          confidence: string
          decay_at: string[]
          decay_words: string[]
          held: boolean
          lines: Json
          markers: number[]
          max_level: number
          organization_id: string
          override_word: string | null
          reporters: number
          rev: number
          score: number
          subject_id: string
        }
        Insert: {
          clock_at?: string | null
          computed_at?: string
          confidence: string
          decay_at: string[]
          decay_words: string[]
          held?: boolean
          lines?: Json
          markers?: number[]
          max_level?: number
          organization_id: string
          override_word?: string | null
          reporters?: number
          rev?: number
          score: number
          subject_id: string
        }
        Update: {
          clock_at?: string | null
          computed_at?: string
          confidence?: string
          decay_at?: string[]
          decay_words?: string[]
          held?: boolean
          lines?: Json
          markers?: number[]
          max_level?: number
          organization_id?: string
          override_word?: string | null
          reporters?: number
          rev?: number
          score?: number
          subject_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "intel_standings_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "intel_standings_subject_fkey"
            columns: ["organization_id", "subject_id"]
            isOneToOne: false
            referencedRelation: "intel_subjects"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      intel_subjects: {
        Row: {
          created_at: string
          handle: string
          handle_key: string
          id: string
          kind: string
          organization_id: string
          override_at: string | null
          override_by: number | null
          override_level: number | null
          override_reason: string | null
          override_word: string | null
          request_only: boolean
          stale_at: string | null
          standing_rev: number
          updated_at: string
        }
        Insert: {
          created_at?: string
          handle: string
          handle_key?: string
          id?: string
          kind: string
          organization_id: string
          override_at?: string | null
          override_by?: number | null
          override_level?: number | null
          override_reason?: string | null
          override_word?: string | null
          request_only?: boolean
          stale_at?: string | null
          standing_rev?: number
          updated_at?: string
        }
        Update: {
          created_at?: string
          handle?: string
          handle_key?: string
          id?: string
          kind?: string
          organization_id?: string
          override_at?: string | null
          override_by?: number | null
          override_level?: number | null
          override_reason?: string | null
          override_word?: string | null
          request_only?: boolean
          stale_at?: string | null
          standing_rev?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "intel_subjects_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "intel_subjects_override_by_fkey"
            columns: ["override_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      intel_task_takers: {
        Row: {
          organization_id: string
          taken_at: string
          task_id: string
          user_id: number
        }
        Insert: {
          organization_id: string
          taken_at?: string
          task_id: string
          user_id: number
        }
        Update: {
          organization_id?: string
          taken_at?: string
          task_id?: string
          user_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "intel_task_takers_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "intel_task_takers_task_fkey"
            columns: ["organization_id", "task_id"]
            isOneToOne: false
            referencedRelation: "intel_collection_tasks"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "intel_task_takers_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      intel_watch: {
        Row: {
          created_at: string
          organization_id: string
          subject_id: string
          user_id: number
        }
        Insert: {
          created_at?: string
          organization_id: string
          subject_id: string
          user_id: number
        }
        Update: {
          created_at?: string
          organization_id?: string
          subject_id?: string
          user_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "intel_watch_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "intel_watch_subject_fkey"
            columns: ["organization_id", "subject_id"]
            isOneToOne: false
            referencedRelation: "intel_subjects"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "intel_watch_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      locations: {
        Row: {
          id: number
          name: string
          organization_id: string
          parent_id: number | null
          type: Database["public"]["Enums"]["location_type"]
        }
        Insert: {
          id?: number
          name: string
          organization_id: string
          parent_id?: number | null
          type: Database["public"]["Enums"]["location_type"]
        }
        Update: {
          id?: number
          name?: string
          organization_id?: string
          parent_id?: number | null
          type?: Database["public"]["Enums"]["location_type"]
        }
        Relationships: [
          {
            foreignKeyName: "locations_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "locations_parent_id_fkey"
            columns: ["parent_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["id"]
          },
        ]
      }
      logistics_supply_asks: {
        Row: {
          closed_at: string | null
          closed_by: number | null
          created_at: string
          created_by: number | null
          era_id: number | null
          id: string
          location_id: number | null
          organization_id: string
          qm_catalog_id: number | null
          quantity_wanted: number
          status: string
          store: string
          updated_at: string
          warehouse_stock_id: number | null
        }
        Insert: {
          closed_at?: string | null
          closed_by?: number | null
          created_at?: string
          created_by?: number | null
          era_id?: number | null
          id?: string
          location_id?: number | null
          organization_id: string
          qm_catalog_id?: number | null
          quantity_wanted: number
          status?: string
          store: string
          updated_at?: string
          warehouse_stock_id?: number | null
        }
        Update: {
          closed_at?: string | null
          closed_by?: number | null
          created_at?: string
          created_by?: number | null
          era_id?: number | null
          id?: string
          location_id?: number | null
          organization_id?: string
          qm_catalog_id?: number | null
          quantity_wanted?: number
          status?: string
          store?: string
          updated_at?: string
          warehouse_stock_id?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "logistics_supply_asks_catalog_fkey"
            columns: ["qm_catalog_id"]
            isOneToOne: false
            referencedRelation: "quartermaster_catalog"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "logistics_supply_asks_closed_by_fkey"
            columns: ["organization_id", "closed_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "logistics_supply_asks_created_by_fkey"
            columns: ["organization_id", "created_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "logistics_supply_asks_era_fkey"
            columns: ["era_id"]
            isOneToOne: false
            referencedRelation: "org_eras"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "logistics_supply_asks_location_fkey"
            columns: ["organization_id", "location_id"]
            isOneToOne: false
            referencedRelation: "quartermaster_locations"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "logistics_supply_asks_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "logistics_supply_asks_stock_fkey"
            columns: ["organization_id", "warehouse_stock_id"]
            isOneToOne: false
            referencedRelation: "v_warehouse_stock_with_qty"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "logistics_supply_asks_stock_fkey"
            columns: ["organization_id", "warehouse_stock_id"]
            isOneToOne: false
            referencedRelation: "warehouse_stock"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      logistics_supply_offers: {
        Row: {
          ask_id: string
          created_at: string
          decline_reason: string | null
          id: string
          member_id: number | null
          organization_id: string
          quantity: number
          received_by: number | null
          status: string
          updated_at: string
        }
        Insert: {
          ask_id: string
          created_at?: string
          decline_reason?: string | null
          id?: string
          member_id?: number | null
          organization_id: string
          quantity: number
          received_by?: number | null
          status?: string
          updated_at?: string
        }
        Update: {
          ask_id?: string
          created_at?: string
          decline_reason?: string | null
          id?: string
          member_id?: number | null
          organization_id?: string
          quantity?: number
          received_by?: number | null
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "logistics_supply_offers_ask_fkey"
            columns: ["organization_id", "ask_id"]
            isOneToOne: false
            referencedRelation: "logistics_supply_asks"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "logistics_supply_offers_member_fkey"
            columns: ["organization_id", "member_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "logistics_supply_offers_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "logistics_supply_offers_received_by_fkey"
            columns: ["organization_id", "received_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      marketplace_categories: {
        Row: {
          active: boolean
          created_at: string
          icon: string | null
          id: number
          listing_kind: string
          name: string
          parent_id: number | null
          slug: string
          sort_order: number
        }
        Insert: {
          active?: boolean
          created_at?: string
          icon?: string | null
          id?: never
          listing_kind?: string
          name: string
          parent_id?: number | null
          slug: string
          sort_order?: number
        }
        Update: {
          active?: boolean
          created_at?: string
          icon?: string | null
          id?: never
          listing_kind?: string
          name?: string
          parent_id?: number | null
          slug?: string
          sort_order?: number
        }
        Relationships: [
          {
            foreignKeyName: "marketplace_categories_parent_id_fkey"
            columns: ["parent_id"]
            isOneToOne: false
            referencedRelation: "marketplace_categories"
            referencedColumns: ["id"]
          },
        ]
      }
      marketplace_contract_acts: {
        Row: {
          act: string
          actor_id: number | null
          as_org: boolean
          contract_id: string
          created_at: string
          id: number
          organization_id: string
          side: string
          stage_id: number | null
        }
        Insert: {
          act: string
          actor_id?: number | null
          as_org?: boolean
          contract_id: string
          created_at?: string
          id?: never
          organization_id: string
          side: string
          stage_id?: number | null
        }
        Update: {
          act?: string
          actor_id?: number | null
          as_org?: boolean
          contract_id?: string
          created_at?: string
          id?: never
          organization_id?: string
          side?: string
          stage_id?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "marketplace_contract_acts_actor_fkey"
            columns: ["organization_id", "actor_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "marketplace_contract_acts_contract_fkey"
            columns: ["contract_id"]
            isOneToOne: false
            referencedRelation: "marketplace_contracts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketplace_contract_acts_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketplace_contract_acts_stage_fkey"
            columns: ["stage_id"]
            isOneToOne: false
            referencedRelation: "marketplace_contract_milestones"
            referencedColumns: ["id"]
          },
        ]
      }
      marketplace_contract_considerations: {
        Row: {
          commodity_id: number | null
          component_type: string
          contract_id: string
          created_at: string
          id: string
          label: string
          notes: string | null
          qm_catalog_id: number | null
          quantity: number
          sort_order: number
        }
        Insert: {
          commodity_id?: number | null
          component_type: string
          contract_id: string
          created_at?: string
          id?: string
          label: string
          notes?: string | null
          qm_catalog_id?: number | null
          quantity: number
          sort_order?: number
        }
        Update: {
          commodity_id?: number | null
          component_type?: string
          contract_id?: string
          created_at?: string
          id?: string
          label?: string
          notes?: string | null
          qm_catalog_id?: number | null
          quantity?: number
          sort_order?: number
        }
        Relationships: [
          {
            foreignKeyName: "marketplace_contract_considerations_commodity_id_fkey"
            columns: ["commodity_id"]
            isOneToOne: false
            referencedRelation: "warehouse_platform_commodities"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketplace_contract_considerations_contract_id_fkey"
            columns: ["contract_id"]
            isOneToOne: false
            referencedRelation: "marketplace_contracts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketplace_contract_considerations_qm_catalog_id_fkey"
            columns: ["qm_catalog_id"]
            isOneToOne: false
            referencedRelation: "quartermaster_catalog"
            referencedColumns: ["id"]
          },
        ]
      }
      marketplace_contract_messages: {
        Row: {
          author_id: number | null
          body: string
          contract_id: string
          created_at: string
          id: number
          organization_id: string
        }
        Insert: {
          author_id?: number | null
          body: string
          contract_id: string
          created_at?: string
          id?: never
          organization_id: string
        }
        Update: {
          author_id?: number | null
          body?: string
          contract_id?: string
          created_at?: string
          id?: never
          organization_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "marketplace_contract_messages_author_fkey"
            columns: ["organization_id", "author_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "marketplace_contract_messages_contract_fkey"
            columns: ["contract_id"]
            isOneToOne: false
            referencedRelation: "marketplace_contracts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketplace_contract_messages_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      marketplace_contract_milestones: {
        Row: {
          amount_uec: number | null
          completed_at: string | null
          completed_by_id: number | null
          contract_id: string
          created_at: string
          delivered_at: string | null
          description: string | null
          id: number
          quantity: number | null
          received_at: string | null
          sort_order: number
          title: string
          unwound_at: string | null
        }
        Insert: {
          amount_uec?: number | null
          completed_at?: string | null
          completed_by_id?: number | null
          contract_id: string
          created_at?: string
          delivered_at?: string | null
          description?: string | null
          id?: never
          quantity?: number | null
          received_at?: string | null
          sort_order?: number
          title: string
          unwound_at?: string | null
        }
        Update: {
          amount_uec?: number | null
          completed_at?: string | null
          completed_by_id?: number | null
          contract_id?: string
          created_at?: string
          delivered_at?: string | null
          description?: string | null
          id?: never
          quantity?: number | null
          received_at?: string | null
          sort_order?: number
          title?: string
          unwound_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "marketplace_contract_milestones_completed_by_id_fkey"
            columns: ["completed_by_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketplace_contract_milestones_contract_id_fkey"
            columns: ["contract_id"]
            isOneToOne: false
            referencedRelation: "marketplace_contracts"
            referencedColumns: ["id"]
          },
        ]
      }
      marketplace_contracts: {
        Row: {
          accepted_at: string | null
          agreed_price_uec: number | null
          blueprint_id: number | null
          buyer_account_id: number | null
          buyer_id: number | null
          buyer_is_org: boolean
          buyer_org_id: string | null
          buyer_org_name: string | null
          cancel_reason: string | null
          cancelled_at: string | null
          completed_at: string | null
          created_at: string
          delivered_at: string | null
          desk_told_at: string | null
          id: string
          kind: string
          listing_id: string | null
          listing_org_id: string | null
          proposed_at: string
          proposed_by_id: number | null
          qm_inventory_id: number | null
          quantity: number | null
          seller_account_id: number | null
          seller_id: number | null
          seller_is_org: boolean
          seller_org_id: string | null
          seller_org_name: string | null
          status: string
          terms_note: string | null
          title: string
          updated_at: string
          warehouse_stock_id: number | null
        }
        Insert: {
          accepted_at?: string | null
          agreed_price_uec?: number | null
          blueprint_id?: number | null
          buyer_account_id?: number | null
          buyer_id?: number | null
          buyer_is_org?: boolean
          buyer_org_id?: string | null
          buyer_org_name?: string | null
          cancel_reason?: string | null
          cancelled_at?: string | null
          completed_at?: string | null
          created_at?: string
          delivered_at?: string | null
          desk_told_at?: string | null
          id?: string
          kind: string
          listing_id?: string | null
          listing_org_id?: string | null
          proposed_at?: string
          proposed_by_id?: number | null
          qm_inventory_id?: number | null
          quantity?: number | null
          seller_account_id?: number | null
          seller_id?: number | null
          seller_is_org?: boolean
          seller_org_id?: string | null
          seller_org_name?: string | null
          status?: string
          terms_note?: string | null
          title: string
          updated_at?: string
          warehouse_stock_id?: number | null
        }
        Update: {
          accepted_at?: string | null
          agreed_price_uec?: number | null
          blueprint_id?: number | null
          buyer_account_id?: number | null
          buyer_id?: number | null
          buyer_is_org?: boolean
          buyer_org_id?: string | null
          buyer_org_name?: string | null
          cancel_reason?: string | null
          cancelled_at?: string | null
          completed_at?: string | null
          created_at?: string
          delivered_at?: string | null
          desk_told_at?: string | null
          id?: string
          kind?: string
          listing_id?: string | null
          listing_org_id?: string | null
          proposed_at?: string
          proposed_by_id?: number | null
          qm_inventory_id?: number | null
          quantity?: number | null
          seller_account_id?: number | null
          seller_id?: number | null
          seller_is_org?: boolean
          seller_org_id?: string | null
          seller_org_name?: string | null
          status?: string
          terms_note?: string | null
          title?: string
          updated_at?: string
          warehouse_stock_id?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "marketplace_contracts_blueprint_fkey"
            columns: ["listing_org_id", "blueprint_id"]
            isOneToOne: false
            referencedRelation: "blueprints"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "marketplace_contracts_buyer_account_fkey"
            columns: ["buyer_org_id", "buyer_account_id"]
            isOneToOne: false
            referencedRelation: "treasury_accounts"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "marketplace_contracts_buyer_id_fkey"
            columns: ["buyer_org_id", "buyer_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "marketplace_contracts_buyer_org_id_fkey"
            columns: ["buyer_org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketplace_contracts_listing_id_fkey"
            columns: ["listing_org_id", "listing_id"]
            isOneToOne: false
            referencedRelation: "marketplace_listings"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "marketplace_contracts_listing_org_fkey"
            columns: ["listing_org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketplace_contracts_proposed_by_id_fkey"
            columns: ["proposed_by_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketplace_contracts_qm_inventory_fkey"
            columns: ["listing_org_id", "qm_inventory_id"]
            isOneToOne: false
            referencedRelation: "quartermaster_inventory"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "marketplace_contracts_qm_inventory_fkey"
            columns: ["listing_org_id", "qm_inventory_id"]
            isOneToOne: false
            referencedRelation: "v_qm_inventory_with_qty"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "marketplace_contracts_seller_account_fkey"
            columns: ["seller_org_id", "seller_account_id"]
            isOneToOne: false
            referencedRelation: "treasury_accounts"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "marketplace_contracts_seller_id_fkey"
            columns: ["seller_org_id", "seller_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "marketplace_contracts_seller_org_id_fkey"
            columns: ["seller_org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketplace_contracts_warehouse_stock_id_fkey"
            columns: ["warehouse_stock_id"]
            isOneToOne: false
            referencedRelation: "v_warehouse_stock_with_qty"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketplace_contracts_warehouse_stock_id_fkey"
            columns: ["warehouse_stock_id"]
            isOneToOne: false
            referencedRelation: "warehouse_stock"
            referencedColumns: ["id"]
          },
        ]
      }
      marketplace_listing_considerations: {
        Row: {
          commodity_id: number | null
          component_type: string
          created_at: string
          id: string
          label: string
          listing_id: string
          notes: string | null
          qm_catalog_id: number | null
          quantity: number
          sort_order: number
        }
        Insert: {
          commodity_id?: number | null
          component_type: string
          created_at?: string
          id?: string
          label: string
          listing_id: string
          notes?: string | null
          qm_catalog_id?: number | null
          quantity: number
          sort_order?: number
        }
        Update: {
          commodity_id?: number | null
          component_type?: string
          created_at?: string
          id?: string
          label?: string
          listing_id?: string
          notes?: string | null
          qm_catalog_id?: number | null
          quantity?: number
          sort_order?: number
        }
        Relationships: [
          {
            foreignKeyName: "marketplace_listing_considerations_commodity_id_fkey"
            columns: ["commodity_id"]
            isOneToOne: false
            referencedRelation: "warehouse_platform_commodities"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketplace_listing_considerations_listing_id_fkey"
            columns: ["listing_id"]
            isOneToOne: false
            referencedRelation: "marketplace_listings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketplace_listing_considerations_qm_catalog_id_fkey"
            columns: ["qm_catalog_id"]
            isOneToOne: false
            referencedRelation: "quartermaster_catalog"
            referencedColumns: ["id"]
          },
        ]
      }
      marketplace_listings: {
        Row: {
          account_id: number | null
          blueprint_id: number | null
          build_capacity: number | null
          buyer_supplies_note: string | null
          by_org: boolean
          category_id: number | null
          created_at: string
          description: string | null
          expires_at: string | null
          expiry_warned_at: string | null
          gone_closed_at: string | null
          id: string
          kind: string
          lead_time_days: number | null
          listed_by_id: number | null
          listing_type: string
          location: string | null
          moderation_closed_at: string | null
          organization_id: string
          platform_location_id: number | null
          price_type: string
          price_uec: number | null
          qm_inventory_id: number | null
          quantity: number | null
          quantity_claimed: number
          review_hidden_at: string | null
          seller_id: number | null
          status: string
          tags: string[]
          title: string
          updated_at: string
          visibility: string
          warehouse_stock_id: number | null
        }
        Insert: {
          account_id?: number | null
          blueprint_id?: number | null
          build_capacity?: number | null
          buyer_supplies_note?: string | null
          by_org?: boolean
          category_id?: number | null
          created_at?: string
          description?: string | null
          expires_at?: string | null
          expiry_warned_at?: string | null
          gone_closed_at?: string | null
          id?: string
          kind: string
          lead_time_days?: number | null
          listed_by_id?: number | null
          listing_type: string
          location?: string | null
          moderation_closed_at?: string | null
          organization_id: string
          platform_location_id?: number | null
          price_type?: string
          price_uec?: number | null
          qm_inventory_id?: number | null
          quantity?: number | null
          quantity_claimed?: number
          review_hidden_at?: string | null
          seller_id?: number | null
          status?: string
          tags?: string[]
          title: string
          updated_at?: string
          visibility?: string
          warehouse_stock_id?: number | null
        }
        Update: {
          account_id?: number | null
          blueprint_id?: number | null
          build_capacity?: number | null
          buyer_supplies_note?: string | null
          by_org?: boolean
          category_id?: number | null
          created_at?: string
          description?: string | null
          expires_at?: string | null
          expiry_warned_at?: string | null
          gone_closed_at?: string | null
          id?: string
          kind?: string
          lead_time_days?: number | null
          listed_by_id?: number | null
          listing_type?: string
          location?: string | null
          moderation_closed_at?: string | null
          organization_id?: string
          platform_location_id?: number | null
          price_type?: string
          price_uec?: number | null
          qm_inventory_id?: number | null
          quantity?: number | null
          quantity_claimed?: number
          review_hidden_at?: string | null
          seller_id?: number | null
          status?: string
          tags?: string[]
          title?: string
          updated_at?: string
          visibility?: string
          warehouse_stock_id?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "marketplace_listings_account_fkey"
            columns: ["organization_id", "account_id"]
            isOneToOne: false
            referencedRelation: "treasury_accounts"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "marketplace_listings_blueprint_fkey"
            columns: ["organization_id", "blueprint_id"]
            isOneToOne: false
            referencedRelation: "blueprints"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "marketplace_listings_category_id_fkey"
            columns: ["category_id"]
            isOneToOne: false
            referencedRelation: "marketplace_categories"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketplace_listings_listed_by_fkey"
            columns: ["organization_id", "listed_by_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "marketplace_listings_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketplace_listings_platform_location_fkey"
            columns: ["platform_location_id"]
            isOneToOne: false
            referencedRelation: "platform_locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketplace_listings_qm_inventory_fkey"
            columns: ["organization_id", "qm_inventory_id"]
            isOneToOne: false
            referencedRelation: "quartermaster_inventory"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "marketplace_listings_qm_inventory_fkey"
            columns: ["organization_id", "qm_inventory_id"]
            isOneToOne: false
            referencedRelation: "v_qm_inventory_with_qty"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "marketplace_listings_seller_id_fkey"
            columns: ["seller_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketplace_listings_warehouse_stock_id_fkey"
            columns: ["warehouse_stock_id"]
            isOneToOne: false
            referencedRelation: "v_warehouse_stock_with_qty"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketplace_listings_warehouse_stock_id_fkey"
            columns: ["warehouse_stock_id"]
            isOneToOne: false
            referencedRelation: "warehouse_stock"
            referencedColumns: ["id"]
          },
        ]
      }
      marketplace_ratings: {
        Row: {
          contract_id: string
          created_at: string
          feedback: string | null
          id: number
          ratee_id: number | null
          ratee_org_id: string | null
          rater_id: number | null
          rater_role: string
          stars: number
        }
        Insert: {
          contract_id: string
          created_at?: string
          feedback?: string | null
          id?: never
          ratee_id?: number | null
          ratee_org_id?: string | null
          rater_id?: number | null
          rater_role: string
          stars: number
        }
        Update: {
          contract_id?: string
          created_at?: string
          feedback?: string | null
          id?: never
          ratee_id?: number | null
          ratee_org_id?: string | null
          rater_id?: number | null
          rater_role?: string
          stars?: number
        }
        Relationships: [
          {
            foreignKeyName: "marketplace_ratings_contract_id_fkey"
            columns: ["contract_id"]
            isOneToOne: false
            referencedRelation: "marketplace_contracts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketplace_ratings_ratee_id_fkey"
            columns: ["ratee_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketplace_ratings_ratee_org_fkey"
            columns: ["ratee_org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketplace_ratings_rater_id_fkey"
            columns: ["rater_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      marketplace_reports: {
        Row: {
          contract_id: string | null
          created_at: string
          decided_at: string | null
          decided_by_user_id: number | null
          decision_words: string | null
          details: string | null
          escalated_at: string | null
          escalated_by_user_id: number | null
          id: number
          listing_id: string | null
          listing_org_id: string | null
          queue: string
          reason_category: string
          reporter_id: number | null
          reporter_org_id: string | null
          reviewed_at: string | null
          reviewed_by_id: string | null
          status: string
        }
        Insert: {
          contract_id?: string | null
          created_at?: string
          decided_at?: string | null
          decided_by_user_id?: number | null
          decision_words?: string | null
          details?: string | null
          escalated_at?: string | null
          escalated_by_user_id?: number | null
          id?: never
          listing_id?: string | null
          listing_org_id?: string | null
          queue?: string
          reason_category: string
          reporter_id?: number | null
          reporter_org_id?: string | null
          reviewed_at?: string | null
          reviewed_by_id?: string | null
          status?: string
        }
        Update: {
          contract_id?: string | null
          created_at?: string
          decided_at?: string | null
          decided_by_user_id?: number | null
          decision_words?: string | null
          details?: string | null
          escalated_at?: string | null
          escalated_by_user_id?: number | null
          id?: never
          listing_id?: string | null
          listing_org_id?: string | null
          queue?: string
          reason_category?: string
          reporter_id?: number | null
          reporter_org_id?: string | null
          reviewed_at?: string | null
          reviewed_by_id?: string | null
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "marketplace_reports_contract_id_fkey"
            columns: ["contract_id"]
            isOneToOne: false
            referencedRelation: "marketplace_contracts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketplace_reports_decided_by_fkey"
            columns: ["listing_org_id", "decided_by_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "marketplace_reports_escalated_by_fkey"
            columns: ["listing_org_id", "escalated_by_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "marketplace_reports_listing_id_fkey"
            columns: ["listing_org_id", "listing_id"]
            isOneToOne: false
            referencedRelation: "marketplace_listings"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "marketplace_reports_listing_org_fkey"
            columns: ["listing_org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketplace_reports_reporter_id_fkey"
            columns: ["reporter_org_id", "reporter_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "marketplace_reports_reporter_org_id_fkey"
            columns: ["reporter_org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      member_absences: {
        Row: {
          created_at: string
          created_by: number
          ended_at: string | null
          ended_by: number | null
          ends_on: string
          id: string
          notified_at: string | null
          organization_id: string
          starts_on: string
          updated_at: string
          user_id: number
        }
        Insert: {
          created_at?: string
          created_by: number
          ended_at?: string | null
          ended_by?: number | null
          ends_on: string
          id?: string
          notified_at?: string | null
          organization_id: string
          starts_on: string
          updated_at?: string
          user_id: number
        }
        Update: {
          created_at?: string
          created_by?: number
          ended_at?: string | null
          ended_by?: number | null
          ends_on?: string
          id?: string
          notified_at?: string | null
          organization_id?: string
          starts_on?: string
          updated_at?: string
          user_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "member_absences_ended_by_fkey"
            columns: ["ended_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "member_absences_member_fkey"
            columns: ["organization_id", "user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "member_absences_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      member_profiles: {
        Row: {
          callsign: string | null
          craft: string | null
          craft_shown: boolean
          intro: string | null
          intro_shown: boolean
          languages: string[] | null
          languages_shown: boolean
          organization_id: string
          tz_shown: boolean
          updated_at: string
          updated_by: number | null
          user_id: number
          week_days: number | null
          week_note: string | null
          week_shown: boolean
        }
        Insert: {
          callsign?: string | null
          craft?: string | null
          craft_shown?: boolean
          intro?: string | null
          intro_shown?: boolean
          languages?: string[] | null
          languages_shown?: boolean
          organization_id: string
          tz_shown?: boolean
          updated_at?: string
          updated_by?: number | null
          user_id: number
          week_days?: number | null
          week_note?: string | null
          week_shown?: boolean
        }
        Update: {
          callsign?: string | null
          craft?: string | null
          craft_shown?: boolean
          intro?: string | null
          intro_shown?: boolean
          languages?: string[] | null
          languages_shown?: boolean
          organization_id?: string
          tz_shown?: boolean
          updated_at?: string
          updated_by?: number | null
          user_id?: number
          week_days?: number | null
          week_note?: string | null
          week_shown?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "member_profiles_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "member_profiles_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "member_profiles_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      member_record_events: {
        Row: {
          actor_system: string | null
          actor_user_id: number | null
          created_at: string
          field: string | null
          from_label: string | null
          id: string
          kind: string
          organization_id: string
          reason: string | null
          seat: string | null
          source: string
          to_label: string | null
          user_id: number
        }
        Insert: {
          actor_system?: string | null
          actor_user_id?: number | null
          created_at?: string
          field?: string | null
          from_label?: string | null
          id?: string
          kind: string
          organization_id: string
          reason?: string | null
          seat?: string | null
          source: string
          to_label?: string | null
          user_id: number
        }
        Update: {
          actor_system?: string | null
          actor_user_id?: number | null
          created_at?: string
          field?: string | null
          from_label?: string | null
          id?: string
          kind?: string
          organization_id?: string
          reason?: string | null
          seat?: string | null
          source?: string
          to_label?: string | null
          user_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "member_record_events_actor_user_id_fkey"
            columns: ["actor_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "member_record_events_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "member_record_events_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      member_suspensions: {
        Row: {
          created_at: string
          created_by: number | null
          ends_at: string
          id: string
          lifted_at: string | null
          lifted_by: number | null
          lifted_reason: string | null
          organization_id: string
          privilege: string
          source: string
          source_id: string
          starts_at: string
          user_id: number
        }
        Insert: {
          created_at?: string
          created_by?: number | null
          ends_at: string
          id?: string
          lifted_at?: string | null
          lifted_by?: number | null
          lifted_reason?: string | null
          organization_id: string
          privilege: string
          source: string
          source_id: string
          starts_at?: string
          user_id: number
        }
        Update: {
          created_at?: string
          created_by?: number | null
          ends_at?: string
          id?: string
          lifted_at?: string | null
          lifted_by?: number | null
          lifted_reason?: string | null
          organization_id?: string
          privilege?: string
          source?: string
          source_id?: string
          starts_at?: string
          user_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "member_suspensions_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "member_suspensions_lifted_by_fkey"
            columns: ["lifted_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "member_suspensions_member_fkey"
            columns: ["organization_id", "user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "member_suspensions_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      mirrored_operation_participation: {
        Row: {
          is_ready: boolean
          mirror_op_id: string
          organization_id: string
          rsvp_status: string
          ship_text: string | null
          updated_at: string
          user_id: number
        }
        Insert: {
          is_ready?: boolean
          mirror_op_id: string
          organization_id?: string
          rsvp_status?: string
          ship_text?: string | null
          updated_at?: string
          user_id: number
        }
        Update: {
          is_ready?: boolean
          mirror_op_id?: string
          organization_id?: string
          rsvp_status?: string
          ship_text?: string | null
          updated_at?: string
          user_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "mirrored_operation_participation_mirror_op_id_fkey"
            columns: ["mirror_op_id"]
            isOneToOne: false
            referencedRelation: "mirrored_operations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "mirrored_operation_participation_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "mirrored_operation_participation_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      mirrored_operations: {
        Row: {
          accepted: boolean
          accepted_at: string | null
          host_peer_id: string
          id: string
          invited_at: string
          last_polled_at: string | null
          organization_id: string
          revoked_at: string | null
          snapshot: Json | null
          snapshot_updated_at: string | null
          version: number
          wanted_version: number
        }
        Insert: {
          accepted?: boolean
          accepted_at?: string | null
          host_peer_id: string
          id: string
          invited_at?: string
          last_polled_at?: string | null
          organization_id?: string
          revoked_at?: string | null
          snapshot?: Json | null
          snapshot_updated_at?: string | null
          version?: number
          wanted_version?: number
        }
        Update: {
          accepted?: boolean
          accepted_at?: string | null
          host_peer_id?: string
          id?: string
          invited_at?: string
          last_polled_at?: string | null
          organization_id?: string
          revoked_at?: string | null
          snapshot?: Json | null
          snapshot_updated_at?: string | null
          version?: number
          wanted_version?: number
        }
        Relationships: [
          {
            foreignKeyName: "mirrored_operations_host_peer_id_fkey"
            columns: ["host_peer_id"]
            isOneToOne: false
            referencedRelation: "alliance_peers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "mirrored_operations_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      myrsi_ally_marks: {
        Row: {
          kind: string
          made_at: string
          n: number
          organization_id: string
          payload: Json | null
          peer_id: string
          ref: string
        }
        Insert: {
          kind: string
          made_at?: string
          n?: number
          organization_id?: string
          payload?: Json | null
          peer_id: string
          ref?: string
        }
        Update: {
          kind?: string
          made_at?: string
          n?: number
          organization_id?: string
          payload?: Json | null
          peer_id?: string
          ref?: string
        }
        Relationships: [
          {
            foreignKeyName: "myrsi_ally_marks_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "myrsi_ally_marks_peer_id_fkey"
            columns: ["peer_id"]
            isOneToOne: false
            referencedRelation: "alliance_peers"
            referencedColumns: ["id"]
          },
        ]
      }
      myrsi_ally_messages: {
        Row: {
          body: string
          by_name: string
          id: string
          organization_id: string
          ours: boolean
          peer_id: string
          read_at: string | null
          refused: string | null
          said_at: string
          sent_at: string | null
          user_id: number | null
        }
        Insert: {
          body: string
          by_name: string
          id?: string
          organization_id?: string
          ours: boolean
          peer_id: string
          read_at?: string | null
          refused?: string | null
          said_at?: string
          sent_at?: string | null
          user_id?: number | null
        }
        Update: {
          body?: string
          by_name?: string
          id?: string
          organization_id?: string
          ours?: boolean
          peer_id?: string
          read_at?: string | null
          refused?: string | null
          said_at?: string
          sent_at?: string | null
          user_id?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "myrsi_ally_messages_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "myrsi_ally_messages_peer_id_fkey"
            columns: ["peer_id"]
            isOneToOne: false
            referencedRelation: "alliance_peers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "myrsi_ally_messages_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      myrsi_ally_state: {
        Row: {
          failures: number
          hold_seen: number
          id: boolean
          last_ok_at: string | null
          next_at: string | null
          organization_id: string
          paused: string | null
          restored: boolean
          switched_on: boolean
          table_number: number
          takes_requests: boolean
          ticket: string | null
        }
        Insert: {
          failures?: number
          hold_seen?: number
          id?: boolean
          last_ok_at?: string | null
          next_at?: string | null
          organization_id?: string
          paused?: string | null
          restored?: boolean
          switched_on?: boolean
          table_number: number
          takes_requests?: boolean
          ticket?: string | null
        }
        Update: {
          failures?: number
          hold_seen?: number
          id?: boolean
          last_ok_at?: string | null
          next_at?: string | null
          organization_id?: string
          paused?: string | null
          restored?: boolean
          switched_on?: boolean
          table_number?: number
          takes_requests?: boolean
          ticket?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "myrsi_ally_state_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      notification_digest_subscriptions: {
        Row: {
          claimed_at: string | null
          confirm_expires_at: string | null
          confirm_sends: number
          confirm_sends_since: string | null
          confirm_sent_at: string | null
          confirm_token_hash: string | null
          created_at: string
          email_ciphertext: string | null
          email_hmac: string | null
          last_failed_at: string | null
          last_sent_at: string | null
          mail_tag: string | null
          organization_id: string
          state: string
          stopped_reason: string | null
          unsubscribe_token_hash: string | null
          updated_at: string
          user_id: number
        }
        Insert: {
          claimed_at?: string | null
          confirm_expires_at?: string | null
          confirm_sends?: number
          confirm_sends_since?: string | null
          confirm_sent_at?: string | null
          confirm_token_hash?: string | null
          created_at?: string
          email_ciphertext?: string | null
          email_hmac?: string | null
          last_failed_at?: string | null
          last_sent_at?: string | null
          mail_tag?: string | null
          organization_id: string
          state: string
          stopped_reason?: string | null
          unsubscribe_token_hash?: string | null
          updated_at?: string
          user_id: number
        }
        Update: {
          claimed_at?: string | null
          confirm_expires_at?: string | null
          confirm_sends?: number
          confirm_sends_since?: string | null
          confirm_sent_at?: string | null
          confirm_token_hash?: string | null
          created_at?: string
          email_ciphertext?: string | null
          email_hmac?: string | null
          last_failed_at?: string | null
          last_sent_at?: string | null
          mail_tag?: string | null
          organization_id?: string
          state?: string
          stopped_reason?: string | null
          unsubscribe_token_hash?: string | null
          updated_at?: string
          user_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "notification_digest_subscriptions_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "notification_digest_subscriptions_user_fkey"
            columns: ["organization_id", "user_id"]
            isOneToOne: true
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      notification_preferences: {
        Row: {
          discord_about_me: boolean | null
          discord_dm_channel_id: string | null
          discord_failed_at: string | null
          discord_ops_duty: boolean | null
          discord_org_business: boolean | null
          discord_trade: boolean | null
          discord_work: boolean | null
          organization_id: string
          push_about_me: boolean | null
          push_ops_duty: boolean | null
          push_org_business: boolean | null
          push_trade: boolean | null
          push_work: boolean | null
          quiet_end: number | null
          quiet_start: number | null
          updated_at: string
          user_id: number
        }
        Insert: {
          discord_about_me?: boolean | null
          discord_dm_channel_id?: string | null
          discord_failed_at?: string | null
          discord_ops_duty?: boolean | null
          discord_org_business?: boolean | null
          discord_trade?: boolean | null
          discord_work?: boolean | null
          organization_id: string
          push_about_me?: boolean | null
          push_ops_duty?: boolean | null
          push_org_business?: boolean | null
          push_trade?: boolean | null
          push_work?: boolean | null
          quiet_end?: number | null
          quiet_start?: number | null
          updated_at?: string
          user_id: number
        }
        Update: {
          discord_about_me?: boolean | null
          discord_dm_channel_id?: string | null
          discord_failed_at?: string | null
          discord_ops_duty?: boolean | null
          discord_org_business?: boolean | null
          discord_trade?: boolean | null
          discord_work?: boolean | null
          organization_id?: string
          push_about_me?: boolean | null
          push_ops_duty?: boolean | null
          push_org_business?: boolean | null
          push_trade?: boolean | null
          push_work?: boolean | null
          quiet_end?: number | null
          quiet_start?: number | null
          updated_at?: string
          user_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "notification_preferences_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "notification_preferences_user_fkey"
            columns: ["organization_id", "user_id"]
            isOneToOne: true
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      notification_push_holds: {
        Row: {
          held_at: string
          id: number
          notification_id: number
          organization_id: string
          user_id: number
        }
        Insert: {
          held_at?: string
          id?: never
          notification_id: number
          organization_id: string
          user_id: number
        }
        Update: {
          held_at?: string
          id?: never
          notification_id?: number
          organization_id?: string
          user_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "notification_push_holds_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "notification_push_holds_user_fkey"
            columns: ["organization_id", "user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      notifications: {
        Row: {
          body: string | null
          category: string
          created_at: string
          id: number
          kind: string
          link: string | null
          metadata: Json
          organization_id: string
          read_at: string | null
          resolved_at: string | null
          resolved_by: string | null
          source: string | null
          source_id: string | null
          title: string
          type: string
          user_id: number
          voice: string | null
        }
        Insert: {
          body?: string | null
          category?: string
          created_at?: string
          id?: never
          kind?: string
          link?: string | null
          metadata?: Json
          organization_id: string
          read_at?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          source?: string | null
          source_id?: string | null
          title: string
          type: string
          user_id: number
          voice?: string | null
        }
        Update: {
          body?: string | null
          category?: string
          created_at?: string
          id?: never
          kind?: string
          link?: string | null
          metadata?: Json
          organization_id?: string
          read_at?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          source?: string | null
          source_id?: string | null
          title?: string
          type?: string
          user_id?: number
          voice?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "notifications_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "notifications_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      office_grant_policy: {
        Row: {
          grants_enabled: boolean
          organization_id: string
          released: string[]
          updated_at: string
          updated_by_id: number | null
        }
        Insert: {
          grants_enabled?: boolean
          organization_id: string
          released?: string[]
          updated_at?: string
          updated_by_id?: number | null
        }
        Update: {
          grants_enabled?: boolean
          organization_id?: string
          released?: string[]
          updated_at?: string
          updated_by_id?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "office_grant_policy_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: true
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "office_grant_policy_updated_by_id_fkey"
            columns: ["updated_by_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      operation_aar_entries: {
        Row: {
          assignee_id: number | null
          author_id: number
          category: string
          content: string
          created_at: string
          done_at: string | null
          done_by: number | null
          id: number
          operation_id: string
          upvotes: number
        }
        Insert: {
          assignee_id?: number | null
          author_id: number
          category?: string
          content: string
          created_at?: string
          done_at?: string | null
          done_by?: number | null
          id?: never
          operation_id: string
          upvotes?: number
        }
        Update: {
          assignee_id?: number | null
          author_id?: number
          category?: string
          content?: string
          created_at?: string
          done_at?: string | null
          done_by?: number | null
          id?: never
          operation_id?: string
          upvotes?: number
        }
        Relationships: [
          {
            foreignKeyName: "operation_aar_entries_assignee_id_fkey"
            columns: ["assignee_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_aar_entries_author_id_fkey"
            columns: ["author_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_aar_entries_done_by_fkey"
            columns: ["done_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_aar_entries_operation_id_fkey"
            columns: ["operation_id"]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: ["id"]
          },
        ]
      }
      operation_alerts: {
        Row: {
          created_at: string
          id: string
          message: string
          operation_id: string
          sender_name: string | null
        }
        Insert: {
          created_at?: string
          id?: string
          message: string
          operation_id: string
          sender_name?: string | null
        }
        Update: {
          created_at?: string
          id?: string
          message?: string
          operation_id?: string
          sender_name?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "operation_alerts_operation_id_fkey"
            columns: ["operation_id"]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: ["id"]
          },
        ]
      }
      operation_allied_orgs: {
        Row: {
          accepted: boolean
          accepted_at: string | null
          id: number
          invited_at: string
          operation_id: string
          organization_id: string
        }
        Insert: {
          accepted?: boolean
          accepted_at?: string | null
          id?: never
          invited_at?: string
          operation_id: string
          organization_id: string
        }
        Update: {
          accepted?: boolean
          accepted_at?: string | null
          id?: never
          invited_at?: string
          operation_id?: string
          organization_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "operation_allied_orgs_operation_id_fkey"
            columns: ["operation_id"]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_allied_orgs_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      operation_allied_participants: {
        Row: {
          avatar_url: string | null
          display_name: string | null
          is_ready: boolean
          operation_id: string
          organization_id: string
          peer_id: string
          remote_user_handle: string
          role: string | null
          rsvp_status: string
          ship_text: string | null
          updated_at: string
        }
        Insert: {
          avatar_url?: string | null
          display_name?: string | null
          is_ready?: boolean
          operation_id: string
          organization_id?: string
          peer_id: string
          remote_user_handle: string
          role?: string | null
          rsvp_status?: string
          ship_text?: string | null
          updated_at?: string
        }
        Update: {
          avatar_url?: string | null
          display_name?: string | null
          is_ready?: boolean
          operation_id?: string
          organization_id?: string
          peer_id?: string
          remote_user_handle?: string
          role?: string | null
          rsvp_status?: string
          ship_text?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "operation_allied_participants_operation_id_fkey"
            columns: ["operation_id"]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_allied_participants_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_allied_participants_peer_id_fkey"
            columns: ["peer_id"]
            isOneToOne: false
            referencedRelation: "alliance_peers"
            referencedColumns: ["id"]
          },
        ]
      }
      operation_award_nominations: {
        Row: {
          created_at: string
          decided_at: string | null
          decided_by: number | null
          id: string
          member_id: number | null
          nominated_by: number | null
          operation_id: string
          organization_id: string
          state: string
          why: string
        }
        Insert: {
          created_at?: string
          decided_at?: string | null
          decided_by?: number | null
          id?: string
          member_id?: number | null
          nominated_by?: number | null
          operation_id: string
          organization_id: string
          state?: string
          why: string
        }
        Update: {
          created_at?: string
          decided_at?: string | null
          decided_by?: number | null
          id?: string
          member_id?: number | null
          nominated_by?: number | null
          operation_id?: string
          organization_id?: string
          state?: string
          why?: string
        }
        Relationships: [
          {
            foreignKeyName: "operation_award_nominations_decided_by_fkey"
            columns: ["organization_id", "decided_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "operation_award_nominations_member_fkey"
            columns: ["organization_id", "member_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "operation_award_nominations_nominated_by_fkey"
            columns: ["organization_id", "nominated_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "operation_award_nominations_operation_fkey"
            columns: ["organization_id", "operation_id"]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "operation_award_nominations_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      operation_board_elements: {
        Row: {
          color: string | null
          created_at: string
          data: Json
          element_type: string
          height: number | null
          id: number
          label: string | null
          layer: number
          operation_id: string
          pos_x: number
          pos_y: number
          rotation: number
          sort_order: number
          width: number | null
        }
        Insert: {
          color?: string | null
          created_at?: string
          data?: Json
          element_type?: string
          height?: number | null
          id?: never
          label?: string | null
          layer?: number
          operation_id: string
          pos_x?: number
          pos_y?: number
          rotation?: number
          sort_order?: number
          width?: number | null
        }
        Update: {
          color?: string | null
          created_at?: string
          data?: Json
          element_type?: string
          height?: number | null
          id?: never
          label?: string | null
          layer?: number
          operation_id?: string
          pos_x?: number
          pos_y?: number
          rotation?: number
          sort_order?: number
          width?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "operation_board_elements_operation_id_fkey"
            columns: ["operation_id"]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: ["id"]
          },
        ]
      }
      operation_command_nodes: {
        Row: {
          assigned_unit_id: number | null
          assigned_user_id: number | null
          color: string | null
          created_at: string
          fleet_group_id: number | null
          icon: string | null
          id: number
          label: string
          live_status: string | null
          node_type: string
          operation_id: string
          parent_id: number | null
          pos_x: number
          pos_y: number
          sort_order: number
        }
        Insert: {
          assigned_unit_id?: number | null
          assigned_user_id?: number | null
          color?: string | null
          created_at?: string
          fleet_group_id?: number | null
          icon?: string | null
          id?: never
          label: string
          live_status?: string | null
          node_type?: string
          operation_id: string
          parent_id?: number | null
          pos_x?: number
          pos_y?: number
          sort_order?: number
        }
        Update: {
          assigned_unit_id?: number | null
          assigned_user_id?: number | null
          color?: string | null
          created_at?: string
          fleet_group_id?: number | null
          icon?: string | null
          id?: never
          label?: string
          live_status?: string | null
          node_type?: string
          operation_id?: string
          parent_id?: number | null
          pos_x?: number
          pos_y?: number
          sort_order?: number
        }
        Relationships: [
          {
            foreignKeyName: "operation_command_nodes_assigned_unit_id_fkey"
            columns: ["assigned_unit_id"]
            isOneToOne: false
            referencedRelation: "units"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_command_nodes_assigned_user_id_fkey"
            columns: ["assigned_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_command_nodes_fleet_group_id_fkey"
            columns: ["fleet_group_id"]
            isOneToOne: false
            referencedRelation: "fleet_groups"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_command_nodes_operation_id_fkey"
            columns: ["operation_id"]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_command_nodes_parent_id_fkey"
            columns: ["parent_id"]
            isOneToOne: false
            referencedRelation: "operation_command_nodes"
            referencedColumns: ["id"]
          },
        ]
      }
      operation_comms_record: {
        Row: {
          actor_id: number | null
          at: string
          from_net_name: string | null
          kind: string
          net_name: string
          operation_id: string
          organization_id: string
          reached: number | null
          source_line_id: string
          subject_id: number | null
          words: string | null
        }
        Insert: {
          actor_id?: number | null
          at: string
          from_net_name?: string | null
          kind: string
          net_name: string
          operation_id: string
          organization_id: string
          reached?: number | null
          source_line_id: string
          subject_id?: number | null
          words?: string | null
        }
        Update: {
          actor_id?: number | null
          at?: string
          from_net_name?: string | null
          kind?: string
          net_name?: string
          operation_id?: string
          organization_id?: string
          reached?: number | null
          source_line_id?: string
          subject_id?: number | null
          words?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "operation_comms_record_actor_id_fkey"
            columns: ["organization_id", "actor_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "operation_comms_record_operation_id_fkey"
            columns: ["organization_id", "operation_id"]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "operation_comms_record_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_comms_record_subject_id_fkey"
            columns: ["organization_id", "subject_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      operation_federated_orgs: {
        Row: {
          accepted: boolean
          accepted_at: string | null
          id: number
          invited_at: string
          operation_id: string
          organization_id: string
          peer_id: string
        }
        Insert: {
          accepted?: boolean
          accepted_at?: string | null
          id?: number
          invited_at?: string
          operation_id: string
          organization_id?: string
          peer_id: string
        }
        Update: {
          accepted?: boolean
          accepted_at?: string | null
          id?: number
          invited_at?: string
          operation_id?: string
          organization_id?: string
          peer_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "operation_federated_orgs_operation_id_fkey"
            columns: ["operation_id"]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_federated_orgs_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_federated_orgs_peer_id_fkey"
            columns: ["peer_id"]
            isOneToOne: false
            referencedRelation: "alliance_peers"
            referencedColumns: ["id"]
          },
        ]
      }
      operation_grants: {
        Row: {
          created_at: string
          granted_by: number | null
          id: number
          operation_id: string
          organization_id: string
          scope: string
          user_id: number
        }
        Insert: {
          created_at?: string
          granted_by?: number | null
          id?: number
          operation_id: string
          organization_id: string
          scope: string
          user_id: number
        }
        Update: {
          created_at?: string
          granted_by?: number | null
          id?: number
          operation_id?: string
          organization_id?: string
          scope?: string
          user_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "operation_grants_granted_by_fkey"
            columns: ["granted_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_grants_operation_id_fkey"
            columns: ["operation_id"]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_grants_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_grants_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      operation_guest_certifications: {
        Row: {
          ally_org_id: string
          certification_id: number
          created_at: string
          operation_id: string
          organization_id: string
        }
        Insert: {
          ally_org_id: string
          certification_id: number
          created_at?: string
          operation_id: string
          organization_id: string
        }
        Update: {
          ally_org_id?: string
          certification_id?: number
          created_at?: string
          operation_id?: string
          organization_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "operation_guest_certifications_operation_fkey"
            columns: ["organization_id", "operation_id"]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "operation_guest_certifications_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_guest_certifications_shared_fkey"
            columns: ["ally_org_id", "certification_id"]
            isOneToOne: false
            referencedRelation: "alliance_shared_certifications"
            referencedColumns: ["organization_id", "certification_id"]
          },
        ]
      }
      operation_intents: {
        Row: {
          intent: string
          operation_id: string
          organization_id: string
          updated_at: string
          user_id: number
        }
        Insert: {
          intent: string
          operation_id: string
          organization_id: string
          updated_at?: string
          user_id: number
        }
        Update: {
          intent?: string
          operation_id?: string
          organization_id?: string
          updated_at?: string
          user_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "operation_intents_operation_id_fkey"
            columns: ["operation_id"]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_intents_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_intents_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      operation_limiting_markers: {
        Row: {
          marker_id: number
          operation_id: string
        }
        Insert: {
          marker_id: number
          operation_id: string
        }
        Update: {
          marker_id?: number
          operation_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "operation_limiting_markers_marker_id_fkey"
            columns: ["marker_id"]
            isOneToOne: false
            referencedRelation: "security_limiting_markers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_limiting_markers_operation_id_fkey"
            columns: ["operation_id"]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: ["id"]
          },
        ]
      }
      operation_locations: {
        Row: {
          created_at: string
          is_primary: boolean
          location_id: number
          operation_id: string
        }
        Insert: {
          created_at?: string
          is_primary?: boolean
          location_id: number
          operation_id: string
        }
        Update: {
          created_at?: string
          is_primary?: boolean
          location_id?: number
          operation_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "operation_locations_location_id_fkey"
            columns: ["location_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_locations_operation_id_fkey"
            columns: ["operation_id"]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: ["id"]
          },
        ]
      }
      operation_log_entries: {
        Row: {
          author_id: number | null
          cost_category: string | null
          cost_description: string | null
          created_at: string
          entry_type: string
          id: number
          log_entry: string
          operation_id: string
          section: string | null
          uec_amount: number | null
        }
        Insert: {
          author_id?: number | null
          cost_category?: string | null
          cost_description?: string | null
          created_at?: string
          entry_type: string
          id?: number
          log_entry: string
          operation_id: string
          section?: string | null
          uec_amount?: number | null
        }
        Update: {
          author_id?: number | null
          cost_category?: string | null
          cost_description?: string | null
          created_at?: string
          entry_type?: string
          id?: number
          log_entry?: string
          operation_id?: string
          section?: string | null
          uec_amount?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "operation_log_entries_author_id_fkey"
            columns: ["author_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_log_entries_operation_id_fkey"
            columns: ["operation_id"]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: ["id"]
          },
        ]
      }
      operation_logistics: {
        Row: {
          category: string
          created_at: string
          fulfilled_by_org_id: string | null
          fulfilled_by_user_id: number | null
          id: number
          item_name: string
          notes: string | null
          operation_id: string
          quantity_fulfilled: number
          quantity_needed: number
          status: string
        }
        Insert: {
          category?: string
          created_at?: string
          fulfilled_by_org_id?: string | null
          fulfilled_by_user_id?: number | null
          id?: never
          item_name: string
          notes?: string | null
          operation_id: string
          quantity_fulfilled?: number
          quantity_needed?: number
          status?: string
        }
        Update: {
          category?: string
          created_at?: string
          fulfilled_by_org_id?: string | null
          fulfilled_by_user_id?: number | null
          id?: never
          item_name?: string
          notes?: string | null
          operation_id?: string
          quantity_fulfilled?: number
          quantity_needed?: number
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "operation_logistics_fulfilled_by_org_id_fkey"
            columns: ["fulfilled_by_org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_logistics_fulfilled_by_user_id_fkey"
            columns: ["fulfilled_by_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_logistics_operation_id_fkey"
            columns: ["operation_id"]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: ["id"]
          },
        ]
      }
      operation_participants: {
        Row: {
          attendance_status: string | null
          is_ready: boolean | null
          joined_at: string
          live_status: string | null
          operation_id: string
          payout_paid_at: string | null
          payout_paid_by: number | null
          payout_share_percent: number | null
          role_requested: string | null
          rsvp_at: string | null
          rsvp_status: string | null
          ship_id: number | null
          ship_utilized: string | null
          user_id: number
          user_ship_id: number | null
        }
        Insert: {
          attendance_status?: string | null
          is_ready?: boolean | null
          joined_at?: string
          live_status?: string | null
          operation_id: string
          payout_paid_at?: string | null
          payout_paid_by?: number | null
          payout_share_percent?: number | null
          role_requested?: string | null
          rsvp_at?: string | null
          rsvp_status?: string | null
          ship_id?: number | null
          ship_utilized?: string | null
          user_id: number
          user_ship_id?: number | null
        }
        Update: {
          attendance_status?: string | null
          is_ready?: boolean | null
          joined_at?: string
          live_status?: string | null
          operation_id?: string
          payout_paid_at?: string | null
          payout_paid_by?: number | null
          payout_share_percent?: number | null
          role_requested?: string | null
          rsvp_at?: string | null
          rsvp_status?: string | null
          ship_id?: number | null
          ship_utilized?: string | null
          user_id?: number
          user_ship_id?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "operation_participants_operation_id_fkey"
            columns: ["operation_id"]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_participants_payout_paid_by_fkey"
            columns: ["payout_paid_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_participants_ship_id_fkey"
            columns: ["ship_id"]
            isOneToOne: false
            referencedRelation: "platform_ships"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_participants_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_participants_user_ship_id_fkey"
            columns: ["user_ship_id"]
            isOneToOne: false
            referencedRelation: "user_ships"
            referencedColumns: ["id"]
          },
        ]
      }
      operation_phases: {
        Row: {
          color: string | null
          created_at: string
          description: string | null
          id: number
          name: string
          operation_id: string
          phase_type: string
          sort_order: number
          status: string
        }
        Insert: {
          color?: string | null
          created_at?: string
          description?: string | null
          id?: never
          name: string
          operation_id: string
          phase_type?: string
          sort_order?: number
          status?: string
        }
        Update: {
          color?: string | null
          created_at?: string
          description?: string | null
          id?: never
          name?: string
          operation_id?: string
          phase_type?: string
          sort_order?: number
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "operation_phases_operation_id_fkey"
            columns: ["operation_id"]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: ["id"]
          },
        ]
      }
      operation_reminders: {
        Row: {
          created_at: string | null
          id: string
          operation_id: string
          remind_at: string
          sent: boolean | null
        }
        Insert: {
          created_at?: string | null
          id?: string
          operation_id: string
          remind_at: string
          sent?: boolean | null
        }
        Update: {
          created_at?: string | null
          id?: string
          operation_id?: string
          remind_at?: string
          sent?: boolean | null
        }
        Relationships: [
          {
            foreignKeyName: "operation_reminders_operation_id_fkey"
            columns: ["operation_id"]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: ["id"]
          },
        ]
      }
      operation_schedule_entries: {
        Row: {
          created_at: string
          id: number
          label: string
          notes: string | null
          operation_id: string
          phase_id: number | null
          scheduled_time: string | null
          sort_order: number
          status: string | null
        }
        Insert: {
          created_at?: string
          id?: never
          label: string
          notes?: string | null
          operation_id: string
          phase_id?: number | null
          scheduled_time?: string | null
          sort_order?: number
          status?: string | null
        }
        Update: {
          created_at?: string
          id?: never
          label?: string
          notes?: string | null
          operation_id?: string
          phase_id?: number | null
          scheduled_time?: string | null
          sort_order?: number
          status?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "operation_schedule_entries_operation_id_fkey"
            columns: ["operation_id"]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_schedule_entries_phase_id_fkey"
            columns: ["phase_id"]
            isOneToOne: false
            referencedRelation: "operation_phases"
            referencedColumns: ["id"]
          },
        ]
      }
      operation_seat_events: {
        Row: {
          actor_id: number | null
          created_at: string
          id: number
          kind: string
          operation_id: string
          organization_id: string
          slot_id: number | null
          user_id: number | null
        }
        Insert: {
          actor_id?: number | null
          created_at?: string
          id?: number
          kind: string
          operation_id: string
          organization_id: string
          slot_id?: number | null
          user_id?: number | null
        }
        Update: {
          actor_id?: number | null
          created_at?: string
          id?: number
          kind?: string
          operation_id?: string
          organization_id?: string
          slot_id?: number | null
          user_id?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "operation_seat_events_actor_id_fkey"
            columns: ["actor_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_seat_events_operation_id_fkey"
            columns: ["operation_id"]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_seat_events_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_seat_events_slot_id_fkey"
            columns: ["slot_id"]
            isOneToOne: false
            referencedRelation: "operation_ship_slots"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_seat_events_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      operation_series: {
        Row: {
          created_at: string
          created_by: number | null
          duration_minutes: number
          every_weeks: number
          id: string
          local_time: string
          made: number
          next_make_at: string | null
          occurrences: number
          organization_id: string
          payload: Json
          rev: number
          stopped_at: string | null
          stopped_by: number | null
          time_zone: string
          updated_at: string
          weekday: number
        }
        Insert: {
          created_at?: string
          created_by?: number | null
          duration_minutes: number
          every_weeks: number
          id?: string
          local_time: string
          made?: number
          next_make_at?: string | null
          occurrences: number
          organization_id: string
          payload: Json
          rev?: number
          stopped_at?: string | null
          stopped_by?: number | null
          time_zone: string
          updated_at?: string
          weekday: number
        }
        Update: {
          created_at?: string
          created_by?: number | null
          duration_minutes?: number
          every_weeks?: number
          id?: string
          local_time?: string
          made?: number
          next_make_at?: string | null
          occurrences?: number
          organization_id?: string
          payload?: Json
          rev?: number
          stopped_at?: string | null
          stopped_by?: number | null
          time_zone?: string
          updated_at?: string
          weekday?: number
        }
        Relationships: [
          {
            foreignKeyName: "operation_series_created_by_fkey"
            columns: ["organization_id", "created_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "operation_series_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_series_stopped_by_fkey"
            columns: ["organization_id", "stopped_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      operation_ship_slots: {
        Row: {
          ask_first: boolean
          capacity: number
          created_at: string
          fleet_booking_id: string | null
          id: number
          label: string
          left_live_booking_ids: string[] | null
          live_status: string | null
          notes: string | null
          operation_id: string
          parent_slot_id: number | null
          required_certification_id: number | null
          seat_role: string | null
          ship_id: number | null
          sort_order: number
          updated_at: string
        }
        Insert: {
          ask_first?: boolean
          capacity?: number
          created_at?: string
          fleet_booking_id?: string | null
          id?: never
          label: string
          left_live_booking_ids?: string[] | null
          live_status?: string | null
          notes?: string | null
          operation_id: string
          parent_slot_id?: number | null
          required_certification_id?: number | null
          seat_role?: string | null
          ship_id?: number | null
          sort_order?: number
          updated_at?: string
        }
        Update: {
          ask_first?: boolean
          capacity?: number
          created_at?: string
          fleet_booking_id?: string | null
          id?: never
          label?: string
          left_live_booking_ids?: string[] | null
          live_status?: string | null
          notes?: string | null
          operation_id?: string
          parent_slot_id?: number | null
          required_certification_id?: number | null
          seat_role?: string | null
          ship_id?: number | null
          sort_order?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "operation_ship_slots_fleet_booking_id_fkey"
            columns: ["fleet_booking_id"]
            isOneToOne: false
            referencedRelation: "fleet_bookings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_ship_slots_operation_id_fkey"
            columns: ["operation_id"]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_ship_slots_parent_slot_id_fkey"
            columns: ["parent_slot_id"]
            isOneToOne: false
            referencedRelation: "operation_ship_slots"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_ship_slots_required_certification_id_fkey"
            columns: ["required_certification_id"]
            isOneToOne: false
            referencedRelation: "certifications"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_ship_slots_ship_id_fkey"
            columns: ["ship_id"]
            isOneToOne: false
            referencedRelation: "platform_ships"
            referencedColumns: ["id"]
          },
        ]
      }
      operation_slot_assignments: {
        Row: {
          assigned_by: number | null
          created_at: string
          id: number
          operation_id: string
          slot_id: number
          status: string
          updated_at: string
          user_id: number
          user_ship_id: number | null
        }
        Insert: {
          assigned_by?: number | null
          created_at?: string
          id?: never
          operation_id: string
          slot_id: number
          status?: string
          updated_at?: string
          user_id: number
          user_ship_id?: number | null
        }
        Update: {
          assigned_by?: number | null
          created_at?: string
          id?: never
          operation_id?: string
          slot_id?: number
          status?: string
          updated_at?: string
          user_id?: number
          user_ship_id?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "operation_slot_assignments_assigned_by_fkey"
            columns: ["assigned_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_slot_assignments_operation_id_fkey"
            columns: ["operation_id"]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_slot_assignments_slot_id_fkey"
            columns: ["slot_id"]
            isOneToOne: false
            referencedRelation: "operation_ship_slots"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_slot_assignments_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_slot_assignments_user_ship_id_fkey"
            columns: ["user_ship_id"]
            isOneToOne: false
            referencedRelation: "user_ships"
            referencedColumns: ["id"]
          },
        ]
      }
      operation_tasks: {
        Row: {
          assigned_unit_id: number | null
          assigned_user_id: number | null
          created_at: string
          description: string | null
          id: number
          operation_id: string
          phase_id: number | null
          priority: string
          sort_order: number
          status: string
          task_type: string
          title: string
        }
        Insert: {
          assigned_unit_id?: number | null
          assigned_user_id?: number | null
          created_at?: string
          description?: string | null
          id?: never
          operation_id: string
          phase_id?: number | null
          priority?: string
          sort_order?: number
          status?: string
          task_type?: string
          title: string
        }
        Update: {
          assigned_unit_id?: number | null
          assigned_user_id?: number | null
          created_at?: string
          description?: string | null
          id?: never
          operation_id?: string
          phase_id?: number | null
          priority?: string
          sort_order?: number
          status?: string
          task_type?: string
          title?: string
        }
        Relationships: [
          {
            foreignKeyName: "operation_tasks_assigned_unit_id_fkey"
            columns: ["assigned_unit_id"]
            isOneToOne: false
            referencedRelation: "units"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_tasks_assigned_user_id_fkey"
            columns: ["assigned_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_tasks_operation_id_fkey"
            columns: ["operation_id"]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_tasks_phase_id_fkey"
            columns: ["phase_id"]
            isOneToOne: false
            referencedRelation: "operation_phases"
            referencedColumns: ["id"]
          },
        ]
      }
      operation_templates: {
        Row: {
          created_at: string
          created_by: number | null
          description: string | null
          id: number
          name: string
          organization_id: string
          payload: Json
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by?: number | null
          description?: string | null
          id?: never
          name: string
          organization_id: string
          payload: Json
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: number | null
          description?: string | null
          id?: never
          name?: string
          organization_id?: string
          payload?: Json
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "operation_templates_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operation_templates_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      operations: {
        Row: {
          aar_ai_generated_at: string | null
          aar_lessons_learned: string | null
          aar_submitted_at: string | null
          aar_submitted_by: number | null
          aar_summary: string | null
          active_end_time: string | null
          active_start_time: string | null
          additional_location_texts: string[]
          clearance_level: number | null
          closed_hulls: Json | null
          closed_spans: Json
          commander_notes: string | null
          comms_plan: Json
          created_at: string
          debrief_locks_at: string | null
          description: string | null
          discord_announcement_channel_id: string | null
          discord_announcement_message_id: string | null
          discord_event_id: string | null
          discord_start_notice: boolean
          discord_start_notice_channel_id: string | null
          discord_start_notice_message_id: string | null
          discord_start_notice_sent_at: string | null
          id: string
          is_joint: boolean
          is_special: boolean | null
          is_training: boolean | null
          joint_version: number
          join_code: string | null
          live_status: string | null
          location_id: number | null
          location_text: string | null
          max_participants: number | null
          name: string
          organization_id: string
          owner_id: number | null
          payout_mode: string
          roe: string | null
          scheduled_end: string | null
          scheduled_start: string | null
          series_detached_at: string | null
          series_id: string | null
          series_seq: number | null
          settle_ready_at: string | null
          settled_at: string | null
          settled_by: number | null
          situation: string | null
          split_basis: Json | null
          status: Database["public"]["Enums"]["operation_status"]
          total_costs: number
          total_uec: number | null
          tracks_uec: boolean | null
          type: Database["public"]["Enums"]["operation_type"]
          unit_id: number | null
          updated_at: string
        }
        Insert: {
          aar_ai_generated_at?: string | null
          aar_lessons_learned?: string | null
          aar_submitted_at?: string | null
          aar_submitted_by?: number | null
          aar_summary?: string | null
          active_end_time?: string | null
          active_start_time?: string | null
          additional_location_texts?: string[]
          clearance_level?: number | null
          closed_hulls?: Json | null
          closed_spans?: Json
          commander_notes?: string | null
          comms_plan?: Json
          created_at?: string
          debrief_locks_at?: string | null
          description?: string | null
          discord_announcement_channel_id?: string | null
          discord_announcement_message_id?: string | null
          discord_event_id?: string | null
          discord_start_notice?: boolean
          discord_start_notice_channel_id?: string | null
          discord_start_notice_message_id?: string | null
          discord_start_notice_sent_at?: string | null
          id?: string
          is_joint?: boolean
          is_special?: boolean | null
          is_training?: boolean | null
          joint_version?: number
          join_code?: string | null
          live_status?: string | null
          location_id?: number | null
          location_text?: string | null
          max_participants?: number | null
          name: string
          organization_id: string
          owner_id?: number | null
          payout_mode?: string
          roe?: string | null
          scheduled_end?: string | null
          scheduled_start?: string | null
          series_detached_at?: string | null
          series_id?: string | null
          series_seq?: number | null
          settle_ready_at?: string | null
          settled_at?: string | null
          settled_by?: number | null
          situation?: string | null
          split_basis?: Json | null
          status?: Database["public"]["Enums"]["operation_status"]
          total_costs?: number
          total_uec?: number | null
          tracks_uec?: boolean | null
          type: Database["public"]["Enums"]["operation_type"]
          unit_id?: number | null
          updated_at?: string
        }
        Update: {
          aar_ai_generated_at?: string | null
          aar_lessons_learned?: string | null
          aar_submitted_at?: string | null
          aar_submitted_by?: number | null
          aar_summary?: string | null
          active_end_time?: string | null
          active_start_time?: string | null
          additional_location_texts?: string[]
          clearance_level?: number | null
          closed_hulls?: Json | null
          closed_spans?: Json
          commander_notes?: string | null
          comms_plan?: Json
          created_at?: string
          debrief_locks_at?: string | null
          description?: string | null
          discord_announcement_channel_id?: string | null
          discord_announcement_message_id?: string | null
          discord_event_id?: string | null
          discord_start_notice?: boolean
          discord_start_notice_channel_id?: string | null
          discord_start_notice_message_id?: string | null
          discord_start_notice_sent_at?: string | null
          id?: string
          is_joint?: boolean
          is_special?: boolean | null
          is_training?: boolean | null
          joint_version?: number
          join_code?: string | null
          live_status?: string | null
          location_id?: number | null
          location_text?: string | null
          max_participants?: number | null
          name?: string
          organization_id?: string
          owner_id?: number | null
          payout_mode?: string
          roe?: string | null
          scheduled_end?: string | null
          scheduled_start?: string | null
          series_detached_at?: string | null
          series_id?: string | null
          series_seq?: number | null
          settle_ready_at?: string | null
          settled_at?: string | null
          settled_by?: number | null
          situation?: string | null
          split_basis?: Json | null
          status?: Database["public"]["Enums"]["operation_status"]
          total_costs?: number
          total_uec?: number | null
          tracks_uec?: boolean | null
          type?: Database["public"]["Enums"]["operation_type"]
          unit_id?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "operations_aar_submitted_by_fkey"
            columns: ["aar_submitted_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operations_location_id_fkey"
            columns: ["location_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operations_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operations_owner_id_fkey"
            columns: ["owner_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operations_series_fkey"
            columns: ["organization_id", "series_id"]
            isOneToOne: false
            referencedRelation: "operation_series"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "operations_settled_by_fkey"
            columns: ["settled_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operations_unit_id_fkey"
            columns: ["unit_id"]
            isOneToOne: false
            referencedRelation: "units"
            referencedColumns: ["id"]
          },
        ]
      }
      org_alliances: {
        Row: {
          ally_asked_at: string | null
          ally_asked_by: string | null
          ally_asked_by_user_id: number | null
          closed_at: string | null
          closed_reason: string | null
          created_at: string | null
          decline_line: string | null
          expires_at: string | null
          id: string
          initiated_by: string
          message: string | null
          nudged_at: string | null
          org_a_api_key_id: string | null
          org_a_feed_id: string | null
          org_a_id: string
          org_b_api_key_id: string | null
          org_b_feed_id: string | null
          org_b_id: string
          sent_by_user_id: number | null
          status: Database["public"]["Enums"]["alliance_status"]
          type: Database["public"]["Enums"]["alliance_type"]
          updated_at: string | null
        }
        Insert: {
          ally_asked_at?: string | null
          ally_asked_by?: string | null
          ally_asked_by_user_id?: number | null
          closed_at?: string | null
          closed_reason?: string | null
          created_at?: string | null
          decline_line?: string | null
          expires_at?: string | null
          id?: string
          initiated_by: string
          message?: string | null
          nudged_at?: string | null
          org_a_api_key_id?: string | null
          org_a_feed_id?: string | null
          org_a_id: string
          org_b_api_key_id?: string | null
          org_b_feed_id?: string | null
          org_b_id: string
          sent_by_user_id?: number | null
          status?: Database["public"]["Enums"]["alliance_status"]
          type?: Database["public"]["Enums"]["alliance_type"]
          updated_at?: string | null
        }
        Update: {
          ally_asked_at?: string | null
          ally_asked_by?: string | null
          ally_asked_by_user_id?: number | null
          closed_at?: string | null
          closed_reason?: string | null
          created_at?: string | null
          decline_line?: string | null
          expires_at?: string | null
          id?: string
          initiated_by?: string
          message?: string | null
          nudged_at?: string | null
          org_a_api_key_id?: string | null
          org_a_feed_id?: string | null
          org_a_id?: string
          org_b_api_key_id?: string | null
          org_b_feed_id?: string | null
          org_b_id?: string
          sent_by_user_id?: number | null
          status?: Database["public"]["Enums"]["alliance_status"]
          type?: Database["public"]["Enums"]["alliance_type"]
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "org_alliances_ally_asked_by_fkey"
            columns: ["ally_asked_by", "ally_asked_by_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "org_alliances_initiated_by_fkey"
            columns: ["initiated_by"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "org_alliances_org_a_api_key_id_fkey"
            columns: ["org_a_api_key_id"]
            isOneToOne: false
            referencedRelation: "api_keys"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "org_alliances_org_a_feed_id_fkey"
            columns: ["org_a_feed_id"]
            isOneToOne: false
            referencedRelation: "trusted_intel_feeds"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "org_alliances_org_a_id_fkey"
            columns: ["org_a_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "org_alliances_org_b_api_key_id_fkey"
            columns: ["org_b_api_key_id"]
            isOneToOne: false
            referencedRelation: "api_keys"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "org_alliances_org_b_feed_id_fkey"
            columns: ["org_b_feed_id"]
            isOneToOne: false
            referencedRelation: "trusted_intel_feeds"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "org_alliances_org_b_id_fkey"
            columns: ["org_b_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "org_alliances_sent_by_fkey"
            columns: ["initiated_by", "sent_by_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      org_audit_log: {
        Row: {
          action: string
          actor_kind: string
          actor_user_id: number | null
          created_at: string
          detail: string | null
          id: string
          organization_id: string
          target_id: string | null
          target_kind: string | null
        }
        Insert: {
          action: string
          actor_kind: string
          actor_user_id?: number | null
          created_at?: string
          detail?: string | null
          id?: string
          organization_id: string
          target_id?: string | null
          target_kind?: string | null
        }
        Update: {
          action?: string
          actor_kind?: string
          actor_user_id?: number | null
          created_at?: string
          detail?: string | null
          id?: string
          organization_id?: string
          target_id?: string | null
          target_kind?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "org_audit_log_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      org_directory_profiles: {
        Row: {
          accepts_diplomatic_messages: boolean
          banner_url: string | null
          created_at: string | null
          description: string | null
          discord_invite_url: string | null
          display_name: string
          focus_areas: string[] | null
          is_listed: boolean | null
          logo_url: string | null
          member_count_display: number | null
          organization_id: string
          recruitment_status: string | null
          rsi_org_url: string | null
          updated_at: string | null
        }
        Insert: {
          accepts_diplomatic_messages?: boolean
          banner_url?: string | null
          created_at?: string | null
          description?: string | null
          discord_invite_url?: string | null
          display_name: string
          focus_areas?: string[] | null
          is_listed?: boolean | null
          logo_url?: string | null
          member_count_display?: number | null
          organization_id: string
          recruitment_status?: string | null
          rsi_org_url?: string | null
          updated_at?: string | null
        }
        Update: {
          accepts_diplomatic_messages?: boolean
          banner_url?: string | null
          created_at?: string | null
          description?: string | null
          discord_invite_url?: string | null
          display_name?: string
          focus_areas?: string[] | null
          is_listed?: boolean | null
          logo_url?: string | null
          member_count_display?: number | null
          organization_id?: string
          recruitment_status?: string | null
          rsi_org_url?: string | null
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "org_directory_profiles_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: true
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      org_eras: {
        Row: {
          id: number
          name: string
          number: number
          organization_id: string
          reversed_at: string | null
          reversed_by_id: number | null
          started_at: string
          started_by_id: number | null
        }
        Insert: {
          id?: never
          name: string
          number: number
          organization_id: string
          reversed_at?: string | null
          reversed_by_id?: number | null
          started_at?: string
          started_by_id?: number | null
        }
        Update: {
          id?: never
          name?: string
          number?: number
          organization_id?: string
          reversed_at?: string | null
          reversed_by_id?: number | null
          started_at?: string
          started_by_id?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "org_eras_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "org_eras_reversed_by_id_fkey"
            columns: ["reversed_by_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "org_eras_started_by_id_fkey"
            columns: ["started_by_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      org_event_answers: {
        Row: {
          answer: string
          answered_at: string
          event_id: string
          organization_id: string
          user_id: number
        }
        Insert: {
          answer: string
          answered_at?: string
          event_id: string
          organization_id: string
          user_id: number
        }
        Update: {
          answer?: string
          answered_at?: string
          event_id?: string
          organization_id?: string
          user_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "org_event_answers_event_fkey"
            columns: ["organization_id", "event_id"]
            isOneToOne: false
            referencedRelation: "org_events"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "org_event_answers_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "org_event_answers_user_fkey"
            columns: ["organization_id", "user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      org_events: {
        Row: {
          audience: string
          cancelled_at: string | null
          cancelled_by: number | null
          era_id: number | null
          id: string
          kind: string
          offer_state: string | null
          on_public_page: boolean
          organization_id: string
          patch_label: string | null
          place_label: string | null
          posted_at: string
          posted_by: number | null
          starts_at: string
          title: string
          unit_id: number | null
          updated_at: string
        }
        Insert: {
          audience?: string
          cancelled_at?: string | null
          cancelled_by?: number | null
          era_id?: number | null
          id?: string
          kind?: string
          offer_state?: string | null
          on_public_page?: boolean
          organization_id: string
          patch_label?: string | null
          place_label?: string | null
          posted_at?: string
          posted_by?: number | null
          starts_at: string
          title: string
          unit_id?: number | null
          updated_at?: string
        }
        Update: {
          audience?: string
          cancelled_at?: string | null
          cancelled_by?: number | null
          era_id?: number | null
          id?: string
          kind?: string
          offer_state?: string | null
          on_public_page?: boolean
          organization_id?: string
          patch_label?: string | null
          place_label?: string | null
          posted_at?: string
          posted_by?: number | null
          starts_at?: string
          title?: string
          unit_id?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "org_events_cancelled_by_fkey"
            columns: ["organization_id", "cancelled_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "org_events_era_id_fkey"
            columns: ["era_id"]
            isOneToOne: false
            referencedRelation: "org_eras"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "org_events_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "org_events_posted_by_fkey"
            columns: ["organization_id", "posted_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "org_events_unit_fkey"
            columns: ["organization_id", "unit_id"]
            isOneToOne: false
            referencedRelation: "units"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      org_released_subscriptions: {
        Row: {
          organization_id: string
          owner_id: string
          released_at: string
          stripe_subscription_id: string
        }
        Insert: {
          organization_id: string
          owner_id: string
          released_at?: string
          stripe_subscription_id: string
        }
        Update: {
          organization_id?: string
          owner_id?: string
          released_at?: string
          stripe_subscription_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "org_released_subscriptions_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "org_released_subscriptions_owner_id_fkey"
            columns: ["owner_id"]
            isOneToOne: false
            referencedRelation: "platform_users"
            referencedColumns: ["id"]
          },
        ]
      }
      org_secrets: {
        Row: {
          created_at: string | null
          id: string
          name: string
          organization_id: string
          vault_secret_id: string
        }
        Insert: {
          created_at?: string | null
          id?: string
          name: string
          organization_id: string
          vault_secret_id: string
        }
        Update: {
          created_at?: string | null
          id?: string
          name?: string
          organization_id?: string
          vault_secret_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "org_secrets_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      org_setup_answers: {
        Row: {
          answered_at: string
          answered_by: number | null
          decision_key: string
          organization_id: string
          release: string
        }
        Insert: {
          answered_at?: string
          answered_by?: number | null
          decision_key: string
          organization_id: string
          release: string
        }
        Update: {
          answered_at?: string
          answered_by?: number | null
          decision_key?: string
          organization_id?: string
          release?: string
        }
        Relationships: [
          {
            foreignKeyName: "org_setup_answers_answered_by_fkey"
            columns: ["answered_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "org_setup_answers_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      org_transfer_requests: {
        Row: {
          completed_at: string | null
          created_at: string
          expires_at: string
          failure_reason: string | null
          from_user_id: string
          id: string
          organization_id: string
          responded_at: string | null
          snapshot_pricing_tier: string
          snapshot_subscription_ends_at: string | null
          snapshot_subscription_status: string | null
          status: string
          to_email_snapshot: string
          to_user_id: string
          transfer_lock_at: string | null
        }
        Insert: {
          completed_at?: string | null
          created_at?: string
          expires_at?: string
          failure_reason?: string | null
          from_user_id: string
          id?: string
          organization_id: string
          responded_at?: string | null
          snapshot_pricing_tier: string
          snapshot_subscription_ends_at?: string | null
          snapshot_subscription_status?: string | null
          status?: string
          to_email_snapshot: string
          to_user_id: string
          transfer_lock_at?: string | null
        }
        Update: {
          completed_at?: string | null
          created_at?: string
          expires_at?: string
          failure_reason?: string | null
          from_user_id?: string
          id?: string
          organization_id?: string
          responded_at?: string | null
          snapshot_pricing_tier?: string
          snapshot_subscription_ends_at?: string | null
          snapshot_subscription_status?: string | null
          status?: string
          to_email_snapshot?: string
          to_user_id?: string
          transfer_lock_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "org_transfer_requests_from_user_id_fkey"
            columns: ["from_user_id"]
            isOneToOne: false
            referencedRelation: "platform_users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "org_transfer_requests_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "org_transfer_requests_to_user_id_fkey"
            columns: ["to_user_id"]
            isOneToOne: false
            referencedRelation: "platform_users"
            referencedColumns: ["id"]
          },
        ]
      }
      organization_ban_appeals: {
        Row: {
          ban_id: number
          case_id: string | null
          created_at: string
          id: number
          organization_id: string
          review_note: string | null
          reviewed_at: string | null
          reviewed_by: number | null
          statement: string
          status: string
        }
        Insert: {
          ban_id: number
          case_id?: string | null
          created_at?: string
          id?: never
          organization_id: string
          review_note?: string | null
          reviewed_at?: string | null
          reviewed_by?: number | null
          statement: string
          status?: string
        }
        Update: {
          ban_id?: number
          case_id?: string | null
          created_at?: string
          id?: never
          organization_id?: string
          review_note?: string | null
          reviewed_at?: string | null
          reviewed_by?: number | null
          statement?: string
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "organization_ban_appeals_ban_id_fkey"
            columns: ["ban_id"]
            isOneToOne: false
            referencedRelation: "organization_bans"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "organization_ban_appeals_case_fkey"
            columns: ["organization_id", "case_id"]
            isOneToOne: false
            referencedRelation: "hr_applications"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "organization_ban_appeals_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "organization_ban_appeals_reviewed_by_fkey"
            columns: ["reviewed_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      organization_bans: {
        Row: {
          banned_at: string
          banned_by: number | null
          discord_id: string | null
          expires_at: string | null
          id: number
          lift_reason: string | null
          lifted_at: string | null
          lifted_by: number | null
          organization_id: string
          reason: string
          subject_deleted_at: string | null
          user_id: number | null
        }
        Insert: {
          banned_at?: string
          banned_by?: number | null
          discord_id?: string | null
          expires_at?: string | null
          id?: never
          lift_reason?: string | null
          lifted_at?: string | null
          lifted_by?: number | null
          organization_id: string
          reason: string
          subject_deleted_at?: string | null
          user_id?: number | null
        }
        Update: {
          banned_at?: string
          banned_by?: number | null
          discord_id?: string | null
          expires_at?: string | null
          id?: never
          lift_reason?: string | null
          lifted_at?: string | null
          lifted_by?: number | null
          organization_id?: string
          reason?: string
          subject_deleted_at?: string | null
          user_id?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "organization_bans_banned_by_fkey"
            columns: ["banned_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "organization_bans_lifted_by_fkey"
            columns: ["lifted_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "organization_bans_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "organization_bans_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      organizations: {
        Row: {
          billing_interval: string | null
          created_at: string | null
          current_period_end: string | null
          features: Json
          id: string
          last_exported_at: string | null
          last_transferred_at: string | null
          member_count: number | null
          member_count_last_updated: string | null
          name: string
          over_cap_grace_until: string | null
          owner_id: string | null
          payment_failed_at: string | null
          previous_owner_id: string | null
          pricing_tier: string | null
          settings: Json | null
          slug: string
          slug_changed_at: string | null
          stripe_customer_id: string | null
          stripe_subscription_id: string | null
          subscription_ends_at: string | null
          subscription_status: string | null
          suspended_at: string | null
          suspended_by: string | null
          suspension_reason: string | null
          tier_override: boolean | null
          tier_override_reason: string | null
          updated_at: string | null
        }
        Insert: {
          billing_interval?: string | null
          created_at?: string | null
          current_period_end?: string | null
          features?: Json
          id?: string
          last_exported_at?: string | null
          last_transferred_at?: string | null
          member_count?: number | null
          member_count_last_updated?: string | null
          name: string
          over_cap_grace_until?: string | null
          owner_id?: string | null
          payment_failed_at?: string | null
          previous_owner_id?: string | null
          pricing_tier?: string | null
          settings?: Json | null
          slug: string
          slug_changed_at?: string | null
          stripe_customer_id?: string | null
          stripe_subscription_id?: string | null
          subscription_ends_at?: string | null
          subscription_status?: string | null
          suspended_at?: string | null
          suspended_by?: string | null
          suspension_reason?: string | null
          tier_override?: boolean | null
          tier_override_reason?: string | null
          updated_at?: string | null
        }
        Update: {
          billing_interval?: string | null
          created_at?: string | null
          current_period_end?: string | null
          features?: Json
          id?: string
          last_exported_at?: string | null
          last_transferred_at?: string | null
          member_count?: number | null
          member_count_last_updated?: string | null
          name?: string
          over_cap_grace_until?: string | null
          owner_id?: string | null
          payment_failed_at?: string | null
          previous_owner_id?: string | null
          pricing_tier?: string | null
          settings?: Json | null
          slug?: string
          slug_changed_at?: string | null
          stripe_customer_id?: string | null
          stripe_subscription_id?: string | null
          subscription_ends_at?: string | null
          subscription_status?: string | null
          suspended_at?: string | null
          suspended_by?: string | null
          suspension_reason?: string | null
          tier_override?: boolean | null
          tier_override_reason?: string | null
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "organizations_owner_id_fkey"
            columns: ["owner_id"]
            isOneToOne: false
            referencedRelation: "platform_users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "organizations_previous_owner_id_fkey"
            columns: ["previous_owner_id"]
            isOneToOne: false
            referencedRelation: "platform_users"
            referencedColumns: ["id"]
          },
        ]
      }
      permissions: {
        Row: {
          category: string
          description: string | null
          id: number
          name: string
        }
        Insert: {
          category: string
          description?: string | null
          id?: number
          name: string
        }
        Update: {
          category?: string
          description?: string | null
          id?: number
          name?: string
        }
        Relationships: []
      }
      personnel_positions: {
        Row: {
          advertise: string
          created_at: string | null
          department: string | null
          description: string | null
          icon: string | null
          id: number
          min_rank_id: number | null
          name: string
          organization_id: string
          unit_id: number | null
          updated_at: string
          want: number | null
        }
        Insert: {
          advertise?: string
          created_at?: string | null
          department?: string | null
          description?: string | null
          icon?: string | null
          id?: number
          min_rank_id?: number | null
          name: string
          organization_id: string
          unit_id?: number | null
          updated_at?: string
          want?: number | null
        }
        Update: {
          advertise?: string
          created_at?: string | null
          department?: string | null
          description?: string | null
          icon?: string | null
          id?: number
          min_rank_id?: number | null
          name?: string
          organization_id?: string
          unit_id?: number | null
          updated_at?: string
          want?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "personnel_positions_min_rank_id_fkey"
            columns: ["min_rank_id"]
            isOneToOne: false
            referencedRelation: "ranks"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "personnel_positions_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "personnel_positions_unit_id_fkey"
            columns: ["unit_id"]
            isOneToOne: false
            referencedRelation: "units"
            referencedColumns: ["id"]
          },
        ]
      }
      platform_admin_notes: {
        Row: {
          id: number
          note: string
          target_id: string
          target_type: string
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          id?: never
          note?: string
          target_id: string
          target_type: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          id?: never
          note?: string
          target_id?: string
          target_type?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: []
      }
      platform_announcements: {
        Row: {
          audience: string
          component: string | null
          content: string
          created_at: string | null
          ends_at: string | null
          expires_at: string | null
          id: string
          is_active: boolean | null
          kind: string | null
          policy_path: string | null
          resolved_at: string | null
          resolves_id: string | null
          starts_at: string | null
          still_works: string | null
          title: string
          type: string | null
          updated_at: string | null
        }
        Insert: {
          audience?: string
          component?: string | null
          content: string
          created_at?: string | null
          ends_at?: string | null
          expires_at?: string | null
          id?: string
          is_active?: boolean | null
          kind?: string | null
          policy_path?: string | null
          resolved_at?: string | null
          resolves_id?: string | null
          starts_at?: string | null
          still_works?: string | null
          title: string
          type?: string | null
          updated_at?: string | null
        }
        Update: {
          audience?: string
          component?: string | null
          content?: string
          created_at?: string | null
          ends_at?: string | null
          expires_at?: string | null
          id?: string
          is_active?: boolean | null
          kind?: string | null
          policy_path?: string | null
          resolved_at?: string | null
          resolves_id?: string | null
          starts_at?: string | null
          still_works?: string | null
          title?: string
          type?: string | null
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "platform_announcements_resolves_id_fkey"
            columns: ["resolves_id"]
            isOneToOne: false
            referencedRelation: "platform_announcements"
            referencedColumns: ["id"]
          },
        ]
      }
      platform_audit_log: {
        Row: {
          action: string
          actor_ip: string | null
          actor_uid: string
          details: Json | null
          id: number
          summary: string | null
          target_id: string | null
          target_label: string | null
          target_type: string | null
          ts: string
        }
        Insert: {
          action: string
          actor_ip?: string | null
          actor_uid: string
          details?: Json | null
          id?: never
          summary?: string | null
          target_id?: string | null
          target_label?: string | null
          target_type?: string | null
          ts?: string
        }
        Update: {
          action?: string
          actor_ip?: string | null
          actor_uid?: string
          details?: Json | null
          id?: never
          summary?: string | null
          target_id?: string | null
          target_label?: string | null
          target_type?: string | null
          ts?: string
        }
        Relationships: []
      }
      platform_banned_discord_ids: {
        Row: {
          created_at: string
          created_by: string | null
          discord_id: string
          id: number
          reason: string | null
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          discord_id: string
          id?: never
          reason?: string | null
        }
        Update: {
          created_at?: string
          created_by?: string | null
          discord_id?: string
          id?: never
          reason?: string | null
        }
        Relationships: []
      }
      platform_banned_subdomains: {
        Row: {
          created_at: string | null
          created_by: string | null
          id: number
          reason: string | null
          subdomain: string
        }
        Insert: {
          created_at?: string | null
          created_by?: string | null
          id?: number
          reason?: string | null
          subdomain: string
        }
        Update: {
          created_at?: string | null
          created_by?: string | null
          id?: number
          reason?: string | null
          subdomain?: string
        }
        Relationships: []
      }
      platform_locations: {
        Row: {
          amenities: Json
          code: string | null
          created_at: string
          external_id: number
          faction_name: string | null
          id: number
          is_armistice: boolean | null
          is_available_live: boolean | null
          is_decommissioned: boolean | null
          is_hidden: boolean
          is_internal: boolean
          is_landable: boolean | null
          is_visible: boolean | null
          jurisdiction_name: string | null
          kind: string
          last_synced_at: string | null
          name: string
          nickname: string | null
          pad_types: string | null
          parent_id: number | null
          path: string | null
          star_system_id: number | null
          uex_date_added: number | null
          uex_date_modified: number | null
          updated_at: string
          wiki_url: string | null
        }
        Insert: {
          amenities?: Json
          code?: string | null
          created_at?: string
          external_id: number
          faction_name?: string | null
          id?: never
          is_armistice?: boolean | null
          is_available_live?: boolean | null
          is_decommissioned?: boolean | null
          is_hidden?: boolean
          is_internal?: boolean
          is_landable?: boolean | null
          is_visible?: boolean | null
          jurisdiction_name?: string | null
          kind: string
          last_synced_at?: string | null
          name: string
          nickname?: string | null
          pad_types?: string | null
          parent_id?: number | null
          path?: string | null
          star_system_id?: number | null
          uex_date_added?: number | null
          uex_date_modified?: number | null
          updated_at?: string
          wiki_url?: string | null
        }
        Update: {
          amenities?: Json
          code?: string | null
          created_at?: string
          external_id?: number
          faction_name?: string | null
          id?: never
          is_armistice?: boolean | null
          is_available_live?: boolean | null
          is_decommissioned?: boolean | null
          is_hidden?: boolean
          is_internal?: boolean
          is_landable?: boolean | null
          is_visible?: boolean | null
          jurisdiction_name?: string | null
          kind?: string
          last_synced_at?: string | null
          name?: string
          nickname?: string | null
          pad_types?: string | null
          parent_id?: number | null
          path?: string | null
          star_system_id?: number | null
          uex_date_added?: number | null
          uex_date_modified?: number | null
          updated_at?: string
          wiki_url?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "platform_locations_parent_id_fkey"
            columns: ["parent_id"]
            isOneToOne: false
            referencedRelation: "platform_locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "platform_locations_star_system_id_fkey"
            columns: ["star_system_id"]
            isOneToOne: false
            referencedRelation: "platform_locations"
            referencedColumns: ["id"]
          },
        ]
      }
      platform_metrics_snapshot: {
        Row: {
          active_subscriptions: number
          arr_cents: number
          by_tier: Json | null
          captured_at: string
          details: Json | null
          id: number
          mrr_cents: number
          paying_orgs: number
          total_orgs: number
        }
        Insert: {
          active_subscriptions?: number
          arr_cents?: number
          by_tier?: Json | null
          captured_at?: string
          details?: Json | null
          id?: never
          mrr_cents?: number
          paying_orgs?: number
          total_orgs?: number
        }
        Update: {
          active_subscriptions?: number
          arr_cents?: number
          by_tier?: Json | null
          captured_at?: string
          details?: Json | null
          id?: never
          mrr_cents?: number
          paying_orgs?: number
          total_orgs?: number
        }
        Relationships: []
      }
      platform_news_posts: {
        Row: {
          announce_discord: boolean
          body: Json
          category: string | null
          created_at: string | null
          discord_announce_error: string | null
          discord_announced_at: string | null
          discord_channel_id: string | null
          discord_message_id: string | null
          display_order: number
          excerpt: string
          featured: boolean
          hero_image_url: string | null
          id: string
          published_at: string | null
          slug: string
          status: string
          title: string
          updated_at: string | null
        }
        Insert: {
          announce_discord?: boolean
          body?: Json
          category?: string | null
          created_at?: string | null
          discord_announce_error?: string | null
          discord_announced_at?: string | null
          discord_channel_id?: string | null
          discord_message_id?: string | null
          display_order?: number
          excerpt?: string
          featured?: boolean
          hero_image_url?: string | null
          id?: string
          published_at?: string | null
          slug: string
          status?: string
          title: string
          updated_at?: string | null
        }
        Update: {
          announce_discord?: boolean
          body?: Json
          category?: string | null
          created_at?: string | null
          discord_announce_error?: string | null
          discord_announced_at?: string | null
          discord_channel_id?: string | null
          discord_message_id?: string | null
          display_order?: number
          excerpt?: string
          featured?: boolean
          hero_image_url?: string | null
          id?: string
          published_at?: string | null
          slug?: string
          status?: string
          title?: string
          updated_at?: string | null
        }
        Relationships: []
      }
      platform_onlycitizens_feed: {
        Row: {
          caption: string | null
          created_at: string | null
          credit: string | null
          display_order: number
          id: string
          image_url: string
          is_active: boolean
          updated_at: string | null
        }
        Insert: {
          caption?: string | null
          created_at?: string | null
          credit?: string | null
          display_order?: number
          id?: string
          image_url: string
          is_active?: boolean
          updated_at?: string | null
        }
        Update: {
          caption?: string | null
          created_at?: string | null
          credit?: string | null
          display_order?: number
          id?: string
          image_url?: string
          is_active?: boolean
          updated_at?: string | null
        }
        Relationships: []
      }
      platform_roadmap_items: {
        Row: {
          accent: string
          body: Json
          created_at: string | null
          display_order: number
          icon: string | null
          id: string
          image_url: string | null
          origin: string
          points: Json
          publish_status: string
          status: string
          tag: string | null
          title: string
          updated_at: string | null
        }
        Insert: {
          accent?: string
          body?: Json
          created_at?: string | null
          display_order?: number
          icon?: string | null
          id?: string
          image_url?: string | null
          origin?: string
          points?: Json
          publish_status?: string
          status?: string
          tag?: string | null
          title: string
          updated_at?: string | null
        }
        Update: {
          accent?: string
          body?: Json
          created_at?: string | null
          display_order?: number
          icon?: string | null
          id?: string
          image_url?: string | null
          origin?: string
          points?: Json
          publish_status?: string
          status?: string
          tag?: string | null
          title?: string
          updated_at?: string | null
        }
        Relationships: []
      }
      platform_settings: {
        Row: {
          key: string
          updated_at: string | null
          value: Json | null
        }
        Insert: {
          key: string
          updated_at?: string | null
          value?: Json | null
        }
        Update: {
          key?: string
          updated_at?: string | null
          value?: Json | null
        }
        Relationships: []
      }
      platform_ships: {
        Row: {
          beam: number | null
          career: string | null
          cargo_capacity: number | null
          created_at: string | null
          crew_max: number | null
          crew_min: number | null
          description: string | null
          external_api_id: number | null
          external_uuid: string | null
          health: number | null
          height: number | null
          id: number
          image_url: string | null
          length: number | null
          manufacturer: string
          manufacturer_code: string | null
          mass: number | null
          max_speed: number | null
          msrp: number | null
          name: string
          pledge_url: string | null
          production_status: string | null
          role: string | null
          scm_speed: number | null
          shield_hp: number | null
          size: string | null
          updated_at: string | null
          wiki_url: string | null
        }
        Insert: {
          beam?: number | null
          career?: string | null
          cargo_capacity?: number | null
          created_at?: string | null
          crew_max?: number | null
          crew_min?: number | null
          description?: string | null
          external_api_id?: number | null
          external_uuid?: string | null
          health?: number | null
          height?: number | null
          id?: number
          image_url?: string | null
          length?: number | null
          manufacturer: string
          manufacturer_code?: string | null
          mass?: number | null
          max_speed?: number | null
          msrp?: number | null
          name: string
          pledge_url?: string | null
          production_status?: string | null
          role?: string | null
          scm_speed?: number | null
          shield_hp?: number | null
          size?: string | null
          updated_at?: string | null
          wiki_url?: string | null
        }
        Update: {
          beam?: number | null
          career?: string | null
          cargo_capacity?: number | null
          created_at?: string | null
          crew_max?: number | null
          crew_min?: number | null
          description?: string | null
          external_api_id?: number | null
          external_uuid?: string | null
          health?: number | null
          height?: number | null
          id?: number
          image_url?: string | null
          length?: number | null
          manufacturer?: string
          manufacturer_code?: string | null
          mass?: number | null
          max_speed?: number | null
          msrp?: number | null
          name?: string
          pledge_url?: string | null
          production_status?: string | null
          role?: string | null
          scm_speed?: number | null
          shield_hp?: number | null
          size?: string | null
          updated_at?: string | null
          wiki_url?: string | null
        }
        Relationships: []
      }
      platform_users: {
        Row: {
          created_at: string | null
          email: string
          id: string
          reviewed_at: string | null
          stripe_customer_id: string | null
          suspended_at: string | null
          tokens_valid_from: string | null
          updated_at: string | null
        }
        Insert: {
          created_at?: string | null
          email: string
          id: string
          reviewed_at?: string | null
          stripe_customer_id?: string | null
          suspended_at?: string | null
          tokens_valid_from?: string | null
          updated_at?: string | null
        }
        Update: {
          created_at?: string | null
          email?: string
          id?: string
          reviewed_at?: string | null
          stripe_customer_id?: string | null
          suspended_at?: string | null
          tokens_valid_from?: string | null
          updated_at?: string | null
        }
        Relationships: []
      }
      position_requirements: {
        Row: {
          certification_id: number | null
          created_at: string
          id: number
          kind: string
          organization_id: string
          position_id: number
          specialisation_id: number | null
          tenure_days: number | null
        }
        Insert: {
          certification_id?: number | null
          created_at?: string
          id?: never
          kind: string
          organization_id: string
          position_id: number
          specialisation_id?: number | null
          tenure_days?: number | null
        }
        Update: {
          certification_id?: number | null
          created_at?: string
          id?: never
          kind?: string
          organization_id?: string
          position_id?: number
          specialisation_id?: number | null
          tenure_days?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "position_requirements_certification_id_fkey"
            columns: ["certification_id"]
            isOneToOne: false
            referencedRelation: "certifications"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "position_requirements_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "position_requirements_position_id_fkey"
            columns: ["position_id"]
            isOneToOne: false
            referencedRelation: "personnel_positions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "position_requirements_specialisation_id_fkey"
            columns: ["specialisation_id"]
            isOneToOne: false
            referencedRelation: "specialization_tags"
            referencedColumns: ["id"]
          },
        ]
      }
      pricing_tiers: {
        Row: {
          annual_price_cents: number
          created_at: string | null
          currency: string
          display_order: number
          features: Json | null
          id: number
          is_active: boolean | null
          max_members: number | null
          min_members: number
          monthly_price_cents: number
          stripe_annual_price_id: string | null
          stripe_monthly_price_id: string | null
          tier_name: string
          updated_at: string | null
        }
        Insert: {
          annual_price_cents: number
          created_at?: string | null
          currency?: string
          display_order: number
          features?: Json | null
          id?: number
          is_active?: boolean | null
          max_members?: number | null
          min_members: number
          monthly_price_cents: number
          stripe_annual_price_id?: string | null
          stripe_monthly_price_id?: string | null
          tier_name: string
          updated_at?: string | null
        }
        Update: {
          annual_price_cents?: number
          created_at?: string | null
          currency?: string
          display_order?: number
          features?: Json | null
          id?: number
          is_active?: boolean | null
          max_members?: number | null
          min_members?: number
          monthly_price_cents?: number
          stripe_annual_price_id?: string | null
          stripe_monthly_price_id?: string | null
          tier_name?: string
          updated_at?: string | null
        }
        Relationships: []
      }
      processed_stripe_events: {
        Row: {
          event_id: string
          event_type: string
          processed_at: string
        }
        Insert: {
          event_id: string
          event_type: string
          processed_at?: string
        }
        Update: {
          event_id?: string
          event_type?: string
          processed_at?: string
        }
        Relationships: []
      }
      push_subscriptions: {
        Row: {
          auth: string | null
          created_at: string
          endpoint: string | null
          id: string
          last_used_at: string
          p256dh: string | null
          subscription: Json | null
          user_agent: string | null
          user_id: number
        }
        Insert: {
          auth?: string | null
          created_at?: string
          endpoint?: string | null
          id?: string
          last_used_at?: string
          p256dh?: string | null
          subscription?: Json | null
          user_agent?: string | null
          user_id: number
        }
        Update: {
          auth?: string | null
          created_at?: string
          endpoint?: string | null
          id?: string
          last_used_at?: string
          p256dh?: string | null
          subscription?: Json | null
          user_agent?: string | null
          user_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "push_subscriptions_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      qm_unit_ask_lines: {
        Row: {
          ask_id: string
          created_at: string
          id: string
          inventory_id: number
          organization_id: string
          quantity_each: number
        }
        Insert: {
          ask_id: string
          created_at?: string
          id?: string
          inventory_id: number
          organization_id: string
          quantity_each: number
        }
        Update: {
          ask_id?: string
          created_at?: string
          id?: string
          inventory_id?: number
          organization_id?: string
          quantity_each?: number
        }
        Relationships: [
          {
            foreignKeyName: "qm_unit_ask_lines_ask_fkey"
            columns: ["organization_id", "ask_id"]
            isOneToOne: false
            referencedRelation: "qm_unit_asks"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "qm_unit_ask_lines_inventory_fkey"
            columns: ["organization_id", "inventory_id"]
            isOneToOne: false
            referencedRelation: "quartermaster_inventory"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "qm_unit_ask_lines_inventory_fkey"
            columns: ["organization_id", "inventory_id"]
            isOneToOne: false
            referencedRelation: "v_qm_inventory_with_qty"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "qm_unit_ask_lines_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      qm_unit_asks: {
        Row: {
          created_at: string
          decided_at: string | null
          decided_by: number | null
          decline_reason: string | null
          due_back_at: string | null
          id: string
          operation_uuid: string | null
          organization_id: string
          reason: string
          requested_by_user_id: number | null
          status: string
          unit_id: number
          updated_at: string
        }
        Insert: {
          created_at?: string
          decided_at?: string | null
          decided_by?: number | null
          decline_reason?: string | null
          due_back_at?: string | null
          id?: string
          operation_uuid?: string | null
          organization_id: string
          reason: string
          requested_by_user_id?: number | null
          status?: string
          unit_id: number
          updated_at?: string
        }
        Update: {
          created_at?: string
          decided_at?: string | null
          decided_by?: number | null
          decline_reason?: string | null
          due_back_at?: string | null
          id?: string
          operation_uuid?: string | null
          organization_id?: string
          reason?: string
          requested_by_user_id?: number | null
          status?: string
          unit_id?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "qm_unit_asks_decided_by_fkey"
            columns: ["organization_id", "decided_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "qm_unit_asks_operation_fkey"
            columns: ["organization_id", "operation_uuid"]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "qm_unit_asks_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "qm_unit_asks_requested_by_fkey"
            columns: ["organization_id", "requested_by_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "qm_unit_asks_unit_fkey"
            columns: ["organization_id", "unit_id"]
            isOneToOne: false
            referencedRelation: "units"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      quartermaster_catalog: {
        Row: {
          attributes: Json
          category: string
          color: string | null
          color2: string | null
          company_name: string | null
          created_at: string
          external_id: number | null
          external_uuid: string | null
          game_version: string | null
          id: number
          is_commodity: boolean
          is_harvestable: boolean
          is_vehicle_item: boolean
          last_synced_at: string | null
          name: string
          organization_id: string | null
          platform_category_id: number | null
          quality: number | null
          screenshot_url: string | null
          size_label: string | null
          slug: string
          source: string
          store_url: string | null
          subcategory: string | null
          thumbnail_url: string | null
          updated_at: string
          vehicle_name: string | null
          wiki_url: string | null
        }
        Insert: {
          attributes?: Json
          category: string
          color?: string | null
          color2?: string | null
          company_name?: string | null
          created_at?: string
          external_id?: number | null
          external_uuid?: string | null
          game_version?: string | null
          id?: never
          is_commodity?: boolean
          is_harvestable?: boolean
          is_vehicle_item?: boolean
          last_synced_at?: string | null
          name: string
          organization_id?: string | null
          platform_category_id?: number | null
          quality?: number | null
          screenshot_url?: string | null
          size_label?: string | null
          slug: string
          source?: string
          store_url?: string | null
          subcategory?: string | null
          thumbnail_url?: string | null
          updated_at?: string
          vehicle_name?: string | null
          wiki_url?: string | null
        }
        Update: {
          attributes?: Json
          category?: string
          color?: string | null
          color2?: string | null
          company_name?: string | null
          created_at?: string
          external_id?: number | null
          external_uuid?: string | null
          game_version?: string | null
          id?: never
          is_commodity?: boolean
          is_harvestable?: boolean
          is_vehicle_item?: boolean
          last_synced_at?: string | null
          name?: string
          organization_id?: string | null
          platform_category_id?: number | null
          quality?: number | null
          screenshot_url?: string | null
          size_label?: string | null
          slug?: string
          source?: string
          store_url?: string | null
          subcategory?: string | null
          thumbnail_url?: string | null
          updated_at?: string
          vehicle_name?: string | null
          wiki_url?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "quartermaster_catalog_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quartermaster_catalog_platform_category_id_fkey"
            columns: ["platform_category_id"]
            isOneToOne: false
            referencedRelation: "quartermaster_platform_categories"
            referencedColumns: ["id"]
          },
        ]
      }
      quartermaster_inventory: {
        Row: {
          acquired_at: string
          catalog_id: number | null
          condition: string
          created_at: string
          custom_name: string | null
          id: number
          is_archived: boolean
          location_id: number | null
          notes: string | null
          organization_id: string
          updated_at: string
        }
        Insert: {
          acquired_at?: string
          catalog_id?: number | null
          condition?: string
          created_at?: string
          custom_name?: string | null
          id?: never
          is_archived?: boolean
          location_id?: number | null
          notes?: string | null
          organization_id: string
          updated_at?: string
        }
        Update: {
          acquired_at?: string
          catalog_id?: number | null
          condition?: string
          created_at?: string
          custom_name?: string | null
          id?: never
          is_archived?: boolean
          location_id?: number | null
          notes?: string | null
          organization_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "quartermaster_inventory_catalog_id_fkey"
            columns: ["catalog_id"]
            isOneToOne: false
            referencedRelation: "quartermaster_catalog"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quartermaster_inventory_location_id_fkey"
            columns: ["location_id"]
            isOneToOne: false
            referencedRelation: "quartermaster_locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quartermaster_inventory_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      quartermaster_inventory_movements: {
        Row: {
          actor_user_id: number
          created_at: string
          delta: number
          era_id: number | null
          id: string
          inventory_id: number
          notes: string | null
          organization_id: string
          reason: string
          related_contract_id: string | null
          related_issuance_id: number | null
          related_stage_id: number | null
        }
        Insert: {
          actor_user_id: number
          created_at?: string
          delta: number
          era_id?: number | null
          id?: string
          inventory_id: number
          notes?: string | null
          organization_id: string
          reason: string
          related_contract_id?: string | null
          related_issuance_id?: number | null
          related_stage_id?: number | null
        }
        Update: {
          actor_user_id?: number
          created_at?: string
          delta?: number
          era_id?: number | null
          id?: string
          inventory_id?: number
          notes?: string | null
          organization_id?: string
          reason?: string
          related_contract_id?: string | null
          related_issuance_id?: number | null
          related_stage_id?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "qm_movements_related_issuance_fk"
            columns: ["related_issuance_id"]
            isOneToOne: false
            referencedRelation: "quartermaster_issuances"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quartermaster_inventory_movements_actor_user_id_fkey"
            columns: ["actor_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quartermaster_inventory_movements_era_id_fkey"
            columns: ["era_id"]
            isOneToOne: false
            referencedRelation: "org_eras"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quartermaster_inventory_movements_inventory_id_fkey"
            columns: ["inventory_id"]
            isOneToOne: false
            referencedRelation: "quartermaster_inventory"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quartermaster_inventory_movements_inventory_id_fkey"
            columns: ["inventory_id"]
            isOneToOne: false
            referencedRelation: "v_qm_inventory_with_qty"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quartermaster_inventory_movements_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quartermaster_inventory_movements_related_contract_fkey"
            columns: ["related_contract_id"]
            isOneToOne: false
            referencedRelation: "marketplace_contracts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quartermaster_inventory_movements_related_stage_fkey"
            columns: ["related_stage_id"]
            isOneToOne: false
            referencedRelation: "marketplace_contract_milestones"
            referencedColumns: ["id"]
          },
        ]
      }
      quartermaster_issuances: {
        Row: {
          blueprint_request_id: number | null
          chase_count: number
          closed_by_user_id: number | null
          created_at: string
          decline_reason: string | null
          declined_at: string | null
          due_back_at: string | null
          id: number
          inventory_id: number
          issued_at: string | null
          issued_by_user_id: number | null
          issued_to_user_id: number
          last_chased_at: string | null
          notes: string | null
          operation_id: number | null
          operation_uuid: string | null
          organization_id: string
          outcome: string | null
          quantity: number
          requested_at: string | null
          requested_by_user_id: number | null
          returned_at: string | null
          returned_quantity: number | null
          status: string
          unit_ask_id: string | null
          updated_at: string
          wiped_era_id: number | null
        }
        Insert: {
          blueprint_request_id?: number | null
          chase_count?: number
          closed_by_user_id?: number | null
          created_at?: string
          decline_reason?: string | null
          declined_at?: string | null
          due_back_at?: string | null
          id?: never
          inventory_id: number
          issued_at?: string | null
          issued_by_user_id?: number | null
          issued_to_user_id: number
          last_chased_at?: string | null
          notes?: string | null
          operation_id?: number | null
          operation_uuid?: string | null
          organization_id: string
          outcome?: string | null
          quantity: number
          requested_at?: string | null
          requested_by_user_id?: number | null
          returned_at?: string | null
          returned_quantity?: number | null
          status?: string
          unit_ask_id?: string | null
          updated_at?: string
          wiped_era_id?: number | null
        }
        Update: {
          blueprint_request_id?: number | null
          chase_count?: number
          closed_by_user_id?: number | null
          created_at?: string
          decline_reason?: string | null
          declined_at?: string | null
          due_back_at?: string | null
          id?: never
          inventory_id?: number
          issued_at?: string | null
          issued_by_user_id?: number | null
          issued_to_user_id?: number
          last_chased_at?: string | null
          notes?: string | null
          operation_id?: number | null
          operation_uuid?: string | null
          organization_id?: string
          outcome?: string | null
          quantity?: number
          requested_at?: string | null
          requested_by_user_id?: number | null
          returned_at?: string | null
          returned_quantity?: number | null
          status?: string
          unit_ask_id?: string | null
          updated_at?: string
          wiped_era_id?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "quartermaster_issuances_blueprint_request_fkey"
            columns: ["organization_id", "blueprint_request_id"]
            isOneToOne: false
            referencedRelation: "blueprint_requests"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "quartermaster_issuances_closed_by_user_id_fkey"
            columns: ["closed_by_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quartermaster_issuances_inventory_id_fkey"
            columns: ["inventory_id"]
            isOneToOne: false
            referencedRelation: "quartermaster_inventory"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quartermaster_issuances_inventory_id_fkey"
            columns: ["inventory_id"]
            isOneToOne: false
            referencedRelation: "v_qm_inventory_with_qty"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quartermaster_issuances_issued_by_user_id_fkey"
            columns: ["issued_by_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quartermaster_issuances_issued_to_user_id_fkey"
            columns: ["issued_to_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quartermaster_issuances_operation_uuid_fkey"
            columns: ["operation_uuid"]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quartermaster_issuances_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quartermaster_issuances_requested_by_user_id_fkey"
            columns: ["requested_by_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quartermaster_issuances_unit_ask_fkey"
            columns: ["organization_id", "unit_ask_id"]
            isOneToOne: false
            referencedRelation: "qm_unit_asks"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "quartermaster_issuances_wiped_era_id_fkey"
            columns: ["wiped_era_id"]
            isOneToOne: false
            referencedRelation: "org_eras"
            referencedColumns: ["id"]
          },
        ]
      }
      quartermaster_levels: {
        Row: {
          catalog_id: number | null
          custom_name: string | null
          id: number
          location_id: number
          min_level: number
          organization_id: string
          set_at: string
          set_by_id: number | null
        }
        Insert: {
          catalog_id?: number | null
          custom_name?: string | null
          id?: never
          location_id: number
          min_level: number
          organization_id: string
          set_at?: string
          set_by_id?: number | null
        }
        Update: {
          catalog_id?: number | null
          custom_name?: string | null
          id?: never
          location_id?: number
          min_level?: number
          organization_id?: string
          set_at?: string
          set_by_id?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "quartermaster_levels_catalog_id_fkey"
            columns: ["catalog_id"]
            isOneToOne: false
            referencedRelation: "quartermaster_catalog"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quartermaster_levels_location_id_fkey"
            columns: ["location_id"]
            isOneToOne: false
            referencedRelation: "quartermaster_locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quartermaster_levels_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quartermaster_levels_set_by_id_fkey"
            columns: ["set_by_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      quartermaster_locations: {
        Row: {
          archived_at: string | null
          archived_by_id: number | null
          created_at: string
          description: string | null
          id: number
          name: string
          organization_id: string
          parent_id: number | null
          platform_location_id: number | null
          sort_order: number
          type: string
          updated_at: string
          user_ship_id: number | null
        }
        Insert: {
          archived_at?: string | null
          archived_by_id?: number | null
          created_at?: string
          description?: string | null
          id?: never
          name: string
          organization_id: string
          parent_id?: number | null
          platform_location_id?: number | null
          sort_order?: number
          type?: string
          updated_at?: string
          user_ship_id?: number | null
        }
        Update: {
          archived_at?: string | null
          archived_by_id?: number | null
          created_at?: string
          description?: string | null
          id?: never
          name?: string
          organization_id?: string
          parent_id?: number | null
          platform_location_id?: number | null
          sort_order?: number
          type?: string
          updated_at?: string
          user_ship_id?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "quartermaster_locations_archived_by_id_fkey"
            columns: ["archived_by_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quartermaster_locations_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quartermaster_locations_parent_id_fkey"
            columns: ["parent_id"]
            isOneToOne: false
            referencedRelation: "quartermaster_locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quartermaster_locations_platform_location_id_fkey"
            columns: ["platform_location_id"]
            isOneToOne: false
            referencedRelation: "platform_locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quartermaster_locations_user_ship_fkey"
            columns: ["organization_id", "user_ship_id"]
            isOneToOne: false
            referencedRelation: "user_ships"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      quartermaster_platform_categories: {
        Row: {
          created_at: string
          display_name: string
          id: number
          is_hidden: boolean
          sort_order: number
          uex_category_id: number
          uex_category_name: string
          uex_section: string | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          display_name: string
          id?: never
          is_hidden?: boolean
          sort_order?: number
          uex_category_id: number
          uex_category_name: string
          uex_section?: string | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          display_name?: string
          id?: never
          is_hidden?: boolean
          sort_order?: number
          uex_category_id?: number
          uex_category_name?: string
          uex_section?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      radio_channels: {
        Row: {
          color: string | null
          id: string
          name: string
          organization_id: string
          sort_order: number | null
          type: string | null
        }
        Insert: {
          color?: string | null
          id: string
          name: string
          organization_id: string
          sort_order?: number | null
          type?: string | null
        }
        Update: {
          color?: string | null
          id?: string
          name?: string
          organization_id?: string
          sort_order?: number | null
          type?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "radio_channels_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      rank_mappings: {
        Row: {
          discord_role_id: string
          organization_id: string
          rank_id: number | null
          role_id: number | null
          written_by: number | null
        }
        Insert: {
          discord_role_id: string
          organization_id: string
          rank_id?: number | null
          role_id?: number | null
          written_by?: number | null
        }
        Update: {
          discord_role_id?: string
          organization_id?: string
          rank_id?: number | null
          role_id?: number | null
          written_by?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "rank_mappings_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "rank_mappings_rank_id_fkey"
            columns: ["rank_id"]
            isOneToOne: false
            referencedRelation: "ranks"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "rank_mappings_role_id_fkey"
            columns: ["role_id"]
            isOneToOne: false
            referencedRelation: "roles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "rank_mappings_written_by_fkey"
            columns: ["written_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      ranks: {
        Row: {
          abbreviation: string | null
          icon_url: string | null
          id: number
          name: string
          organization_id: string
          sort_order: number | null
        }
        Insert: {
          abbreviation?: string | null
          icon_url?: string | null
          id?: number
          name: string
          organization_id: string
          sort_order?: number | null
        }
        Update: {
          abbreviation?: string | null
          icon_url?: string | null
          id?: number
          name?: string
          organization_id?: string
          sort_order?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "ranks_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      release_notices: {
        Row: {
          action_id: string | null
          action_source: string | null
          audience_permission: string | null
          body: string
          created_at: string
          id: string
          key: string
          link: string | null
          link_label: string | null
          module: string
          organization_id: string
          priority: number
          title: string
          version: string
        }
        Insert: {
          action_id?: string | null
          action_source?: string | null
          audience_permission?: string | null
          body: string
          created_at?: string
          id?: string
          key: string
          link?: string | null
          link_label?: string | null
          module: string
          organization_id: string
          priority?: number
          title: string
          version: string
        }
        Update: {
          action_id?: string | null
          action_source?: string | null
          audience_permission?: string | null
          body?: string
          created_at?: string
          id?: string
          key?: string
          link?: string | null
          link_label?: string | null
          module?: string
          organization_id?: string
          priority?: number
          title?: string
          version?: string
        }
        Relationships: [
          {
            foreignKeyName: "release_notices_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      reputation_history: {
        Row: {
          admin_user_id: number
          change_date: string
          id: number
          new_reputation: number
          old_reputation: number
          organization_id: string
          reason: string
          user_id: number | null
        }
        Insert: {
          admin_user_id: number
          change_date?: string
          id?: number
          new_reputation: number
          old_reputation: number
          organization_id: string
          reason: string
          user_id?: number | null
        }
        Update: {
          admin_user_id?: number
          change_date?: string
          id?: number
          new_reputation?: number
          old_reputation?: number
          organization_id?: string
          reason?: string
          user_id?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "reputation_history_admin_user_id_fkey"
            columns: ["admin_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reputation_history_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reputation_history_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      request_responders: {
        Row: {
          created_at: string
          crew_callsign: string | null
          element_id: string | null
          request_id: string
          user_id: number
        }
        Insert: {
          created_at?: string
          crew_callsign?: string | null
          element_id?: string | null
          request_id: string
          user_id: number
        }
        Update: {
          created_at?: string
          crew_callsign?: string | null
          element_id?: string | null
          request_id?: string
          user_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "request_responders_element_fkey"
            columns: ["element_id"]
            isOneToOne: false
            referencedRelation: "duty_elements"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "request_responders_request_id_fkey"
            columns: ["request_id"]
            isOneToOne: false
            referencedRelation: "service_requests"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "request_responders_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      role_permissions: {
        Row: {
          permission_id: number
          role_id: number
        }
        Insert: {
          permission_id: number
          role_id: number
        }
        Update: {
          permission_id?: number
          role_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "role_permissions_permission_id_fkey"
            columns: ["permission_id"]
            isOneToOne: false
            referencedRelation: "permissions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "role_permissions_role_id_fkey"
            columns: ["role_id"]
            isOneToOne: false
            referencedRelation: "roles"
            referencedColumns: ["id"]
          },
        ]
      }
      roles: {
        Row: {
          description: string | null
          id: number
          is_system: boolean | null
          name: string
          organization_id: string
        }
        Insert: {
          description?: string | null
          id?: number
          is_system?: boolean | null
          name: string
          organization_id: string
        }
        Update: {
          description?: string | null
          id?: number
          is_system?: boolean | null
          name?: string
          organization_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "roles_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      sanction_actions: {
        Row: {
          answered_at: string | null
          answered_by: number | null
          answered_reason: string | null
          conduct_id: number | null
          created_at: string
          created_by: number | null
          election_id: number | null
          holder_id: number | null
          hr_case_id: string | null
          id: string
          item_key: string
          judgment_id: string | null
          kind: string
          ledger_entry_id: string | null
          mode: string
          notified_at: string | null
          order_id: string | null
          organization_id: string
          params: Json
          source: string
          state: string
          suspension_id: string | null
          target_user_id: number
          transfer_case_id: string | null
          undoes_action_id: string | null
          updated_at: string
        }
        Insert: {
          answered_at?: string | null
          answered_by?: number | null
          answered_reason?: string | null
          conduct_id?: number | null
          created_at?: string
          created_by?: number | null
          election_id?: number | null
          holder_id?: number | null
          hr_case_id?: string | null
          id?: string
          item_key: string
          judgment_id?: string | null
          kind: string
          ledger_entry_id?: string | null
          mode: string
          notified_at?: string | null
          order_id?: string | null
          organization_id: string
          params?: Json
          source: string
          state: string
          suspension_id?: string | null
          target_user_id: number
          transfer_case_id?: string | null
          undoes_action_id?: string | null
          updated_at?: string
        }
        Update: {
          answered_at?: string | null
          answered_by?: number | null
          answered_reason?: string | null
          conduct_id?: number | null
          created_at?: string
          created_by?: number | null
          election_id?: number | null
          holder_id?: number | null
          hr_case_id?: string | null
          id?: string
          item_key?: string
          judgment_id?: string | null
          kind?: string
          ledger_entry_id?: string | null
          mode?: string
          notified_at?: string | null
          order_id?: string | null
          organization_id?: string
          params?: Json
          source?: string
          state?: string
          suspension_id?: string | null
          target_user_id?: number
          transfer_case_id?: string | null
          undoes_action_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "sanction_actions_answered_by_fkey"
            columns: ["answered_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sanction_actions_conduct_fkey"
            columns: ["organization_id", "conduct_id"]
            isOneToOne: false
            referencedRelation: "conduct_records"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "sanction_actions_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sanction_actions_election_fkey"
            columns: ["organization_id", "election_id"]
            isOneToOne: false
            referencedRelation: "government_elections"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "sanction_actions_holder_fkey"
            columns: ["organization_id", "holder_id"]
            isOneToOne: false
            referencedRelation: "government_position_holders"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "sanction_actions_hr_case_fkey"
            columns: ["organization_id", "hr_case_id"]
            isOneToOne: false
            referencedRelation: "hr_applications"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "sanction_actions_judgment_fkey"
            columns: ["organization_id", "judgment_id"]
            isOneToOne: false
            referencedRelation: "government_judgments"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "sanction_actions_order_fkey"
            columns: ["organization_id", "order_id"]
            isOneToOne: false
            referencedRelation: "government_orders"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "sanction_actions_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sanction_actions_suspension_fkey"
            columns: ["organization_id", "suspension_id"]
            isOneToOne: false
            referencedRelation: "member_suspensions"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "sanction_actions_target_fkey"
            columns: ["organization_id", "target_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "sanction_actions_transfer_case_fkey"
            columns: ["organization_id", "transfer_case_id"]
            isOneToOne: false
            referencedRelation: "hr_applications"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "sanction_actions_undoes_fkey"
            columns: ["organization_id", "undoes_action_id"]
            isOneToOne: false
            referencedRelation: "sanction_actions"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      security_clearances: {
        Row: {
          description: string | null
          id: number
          level: number
          name: string
          organization_id: string
        }
        Insert: {
          description?: string | null
          id?: number
          level: number
          name: string
          organization_id: string
        }
        Update: {
          description?: string | null
          id?: number
          level?: number
          name?: string
          organization_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "security_clearances_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      security_events: {
        Row: {
          action: string | null
          actor_ip: string | null
          actor_user_id: string | null
          details: Json | null
          event: string
          id: number
          ip_source: string | null
          organization_id: string | null
          outcome: string | null
          ts: string
        }
        Insert: {
          action?: string | null
          actor_ip?: string | null
          actor_user_id?: string | null
          details?: Json | null
          event: string
          id?: never
          ip_source?: string | null
          organization_id?: string | null
          outcome?: string | null
          ts?: string
        }
        Update: {
          action?: string | null
          actor_ip?: string | null
          actor_user_id?: string | null
          details?: Json | null
          event?: string
          id?: never
          ip_source?: string | null
          organization_id?: string | null
          outcome?: string | null
          ts?: string
        }
        Relationships: []
      }
      security_limiting_markers: {
        Row: {
          code: string
          description: string | null
          id: number
          name: string
          organization_id: string
          sync_restricted: boolean | null
        }
        Insert: {
          code: string
          description?: string | null
          id?: number
          name: string
          organization_id: string
          sync_restricted?: boolean | null
        }
        Update: {
          code?: string
          description?: string | null
          id?: number
          name?: string
          organization_id?: string
          sync_restricted?: boolean | null
        }
        Relationships: [
          {
            foreignKeyName: "security_limiting_markers_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      service_requests: {
        Row: {
          accepted_at: string | null
          client_feedback: string | null
          client_id: number | null
          client_rating: number | null
          closed_at: string | null
          created_at: string
          description: string
          discord_message_id: string | null
          door: string | null
          id: string
          lead_responder_id: number | null
          location: string
          medigel_consumed: number | null
          notes: string | null
          operation_id: string | null
          organization_id: string
          partner_org_id: string | null
          partner_stamped_at: string | null
          party_info: string | null
          queued_reason: string | null
          rated: boolean | null
          rating_dismissed_at: string | null
          secondary_client_handles: string[] | null
          service_type: string
          status: Database["public"]["Enums"]["service_request_status"]
          stood_down_reason: string | null
          threat_level: Database["public"]["Enums"]["threat_level"]
          triaged_at: string | null
          uec_earned: number | null
          unregistered_client_rsi_handle: string | null
          updated_at: string
          urgency: Database["public"]["Enums"]["urgency_level"]
        }
        Insert: {
          accepted_at?: string | null
          client_feedback?: string | null
          client_id?: number | null
          client_rating?: number | null
          closed_at?: string | null
          created_at?: string
          description: string
          discord_message_id?: string | null
          door?: string | null
          id: string
          lead_responder_id?: number | null
          location: string
          medigel_consumed?: number | null
          notes?: string | null
          operation_id?: string | null
          organization_id: string
          partner_org_id?: string | null
          partner_stamped_at?: string | null
          party_info?: string | null
          queued_reason?: string | null
          rated?: boolean | null
          rating_dismissed_at?: string | null
          secondary_client_handles?: string[] | null
          service_type: string
          status: Database["public"]["Enums"]["service_request_status"]
          stood_down_reason?: string | null
          threat_level?: Database["public"]["Enums"]["threat_level"]
          triaged_at?: string | null
          uec_earned?: number | null
          unregistered_client_rsi_handle?: string | null
          updated_at?: string
          urgency: Database["public"]["Enums"]["urgency_level"]
        }
        Update: {
          accepted_at?: string | null
          client_feedback?: string | null
          client_id?: number | null
          client_rating?: number | null
          closed_at?: string | null
          created_at?: string
          description?: string
          discord_message_id?: string | null
          door?: string | null
          id?: string
          lead_responder_id?: number | null
          location?: string
          medigel_consumed?: number | null
          notes?: string | null
          operation_id?: string | null
          organization_id?: string
          partner_org_id?: string | null
          partner_stamped_at?: string | null
          party_info?: string | null
          queued_reason?: string | null
          rated?: boolean | null
          rating_dismissed_at?: string | null
          secondary_client_handles?: string[] | null
          service_type?: string
          status?: Database["public"]["Enums"]["service_request_status"]
          stood_down_reason?: string | null
          threat_level?: Database["public"]["Enums"]["threat_level"]
          triaged_at?: string | null
          uec_earned?: number | null
          unregistered_client_rsi_handle?: string | null
          updated_at?: string
          urgency?: Database["public"]["Enums"]["urgency_level"]
        }
        Relationships: [
          {
            foreignKeyName: "service_requests_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "service_requests_lead_responder_id_fkey"
            columns: ["lead_responder_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "service_requests_operation_id_fkey"
            columns: ["operation_id"]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "service_requests_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      service_types: {
        Row: {
          color: string | null
          created_at: string | null
          description: string | null
          discord_channel_id: string | null
          icon: string | null
          id: number
          is_active: boolean | null
          name: string
          organization_id: string
        }
        Insert: {
          color?: string | null
          created_at?: string | null
          description?: string | null
          discord_channel_id?: string | null
          icon?: string | null
          id?: number
          is_active?: boolean | null
          name: string
          organization_id: string
        }
        Update: {
          color?: string | null
          created_at?: string | null
          description?: string | null
          discord_channel_id?: string | null
          icon?: string | null
          id?: number
          is_active?: boolean | null
          name?: string
          organization_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "service_types_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      settings: {
        Row: {
          key: string
          organization_id: string
          value: Json | null
        }
        Insert: {
          key: string
          organization_id: string
          value?: Json | null
        }
        Update: {
          key?: string
          organization_id?: string
          value?: Json | null
        }
        Relationships: [
          {
            foreignKeyName: "settings_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      specialization_tags: {
        Row: {
          description: string | null
          icon: string | null
          id: number
          image_url: string | null
          name: string
          organization_id: string
        }
        Insert: {
          description?: string | null
          icon?: string | null
          id?: number
          image_url?: string | null
          name: string
          organization_id: string
        }
        Update: {
          description?: string | null
          icon?: string | null
          id?: number
          image_url?: string | null
          name?: string
          organization_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "specialization_tags_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      status_history: {
        Row: {
          client_visible: boolean
          id: number
          note: string | null
          request_id: string | null
          status: Database["public"]["Enums"]["service_request_status"]
          updated_at: string
          updated_by: number | null
        }
        Insert: {
          client_visible?: boolean
          id?: number
          note?: string | null
          request_id?: string | null
          status: Database["public"]["Enums"]["service_request_status"]
          updated_at?: string
          updated_by?: number | null
        }
        Update: {
          client_visible?: boolean
          id?: number
          note?: string | null
          request_id?: string | null
          status?: Database["public"]["Enums"]["service_request_status"]
          updated_at?: string
          updated_by?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "status_history_request_id_fkey"
            columns: ["request_id"]
            isOneToOne: false
            referencedRelation: "service_requests"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "status_history_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      support_report_events: {
        Row: {
          act: string
          actor: string
          actor_user_id: number | null
          at: string
          id: string
          organization_id: string
          report_id: string
          words: string | null
        }
        Insert: {
          act: string
          actor: string
          actor_user_id?: number | null
          at?: string
          id?: string
          organization_id: string
          report_id: string
          words?: string | null
        }
        Update: {
          act?: string
          actor?: string
          actor_user_id?: number | null
          at?: string
          id?: string
          organization_id?: string
          report_id?: string
          words?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "support_report_events_actor_fkey"
            columns: ["organization_id", "actor_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "support_report_events_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "support_report_events_report_fkey"
            columns: ["organization_id", "report_id"]
            isOneToOne: false
            referencedRelation: "support_reports"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      support_reports: {
        Row: {
          answer: string | null
          answered_at: string | null
          billing_invoices: string[]
          billing_kind: string | null
          blocking: boolean
          checklist: Json | null
          closed_at: string | null
          created_at: string
          credit_ok: boolean
          envelope: Json | null
          escalated_at: string | null
          escalated_by: number | null
          fingerprint: string | null
          frame_bytes: number | null
          frame_deleted_at: string | null
          frame_path: string | null
          frame_reach: Json | null
          frame_sent: boolean
          id: string
          kind: string
          lane: string | null
          last_moved_at: string
          merged_into: string | null
          organization_id: string
          origin: string
          portal_user_id: string | null
          question: string | null
          reporter_id: number | null
          screen: string | null
          state: string
          state_words: string | null
          thread_id: string | null
          valve_offered_at: string | null
          what_instead: string | null
          witness_count: number
          words: string
        }
        Insert: {
          answer?: string | null
          answered_at?: string | null
          billing_invoices?: string[]
          billing_kind?: string | null
          blocking?: boolean
          checklist?: Json | null
          closed_at?: string | null
          created_at?: string
          credit_ok?: boolean
          envelope?: Json | null
          escalated_at?: string | null
          escalated_by?: number | null
          fingerprint?: string | null
          frame_bytes?: number | null
          frame_deleted_at?: string | null
          frame_path?: string | null
          frame_reach?: Json | null
          frame_sent?: boolean
          id?: string
          kind: string
          lane?: string | null
          last_moved_at?: string
          merged_into?: string | null
          organization_id: string
          origin?: string
          portal_user_id?: string | null
          question?: string | null
          reporter_id?: number | null
          screen?: string | null
          state?: string
          state_words?: string | null
          thread_id?: string | null
          valve_offered_at?: string | null
          what_instead?: string | null
          witness_count?: number
          words: string
        }
        Update: {
          answer?: string | null
          answered_at?: string | null
          billing_invoices?: string[]
          billing_kind?: string | null
          blocking?: boolean
          checklist?: Json | null
          closed_at?: string | null
          created_at?: string
          credit_ok?: boolean
          envelope?: Json | null
          escalated_at?: string | null
          escalated_by?: number | null
          fingerprint?: string | null
          frame_bytes?: number | null
          frame_deleted_at?: string | null
          frame_path?: string | null
          frame_reach?: Json | null
          frame_sent?: boolean
          id?: string
          kind?: string
          lane?: string | null
          last_moved_at?: string
          merged_into?: string | null
          organization_id?: string
          origin?: string
          portal_user_id?: string | null
          question?: string | null
          reporter_id?: number | null
          screen?: string | null
          state?: string
          state_words?: string | null
          thread_id?: string | null
          valve_offered_at?: string | null
          what_instead?: string | null
          witness_count?: number
          words?: string
        }
        Relationships: [
          {
            foreignKeyName: "support_reports_escalated_by_fkey"
            columns: ["organization_id", "escalated_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "support_reports_merged_into_fkey"
            columns: ["organization_id", "merged_into"]
            isOneToOne: false
            referencedRelation: "support_reports"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "support_reports_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "support_reports_reporter_fkey"
            columns: ["organization_id", "reporter_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "support_reports_thread_id_fkey"
            columns: ["thread_id"]
            isOneToOne: false
            referencedRelation: "support_threads"
            referencedColumns: ["id"]
          },
        ]
      }
      support_threads: {
        Row: {
          blocking: boolean
          created_at: string
          fingerprint: string | null
          fixed_in_build: string | null
          help_answer_id: string | null
          id: string
          kind: string
          org_count: number
          release_line: string | null
          roadmap_item_id: string | null
          size: string | null
          state: string
          title: string | null
          updated_at: string
          voice_members: number
          voice_orgs: number
          votable: boolean
        }
        Insert: {
          blocking?: boolean
          created_at?: string
          fingerprint?: string | null
          fixed_in_build?: string | null
          help_answer_id?: string | null
          id?: string
          kind: string
          org_count?: number
          release_line?: string | null
          roadmap_item_id?: string | null
          size?: string | null
          state?: string
          title?: string | null
          updated_at?: string
          voice_members?: number
          voice_orgs?: number
          votable?: boolean
        }
        Update: {
          blocking?: boolean
          created_at?: string
          fingerprint?: string | null
          fixed_in_build?: string | null
          help_answer_id?: string | null
          id?: string
          kind?: string
          org_count?: number
          release_line?: string | null
          roadmap_item_id?: string | null
          size?: string | null
          state?: string
          title?: string | null
          updated_at?: string
          voice_members?: number
          voice_orgs?: number
          votable?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "support_threads_roadmap_item_id_fkey"
            columns: ["roadmap_item_id"]
            isOneToOne: true
            referencedRelation: "platform_roadmap_items"
            referencedColumns: ["id"]
          },
        ]
      }
      support_voices: {
        Row: {
          created_at: string
          month: string
          organization_id: string
          thread_id: string
          user_id: number
        }
        Insert: {
          created_at?: string
          month: string
          organization_id: string
          thread_id: string
          user_id: number
        }
        Update: {
          created_at?: string
          month?: string
          organization_id?: string
          thread_id?: string
          user_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "support_voices_member_fkey"
            columns: ["organization_id", "user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "support_voices_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "support_voices_thread_id_fkey"
            columns: ["thread_id"]
            isOneToOne: false
            referencedRelation: "support_threads"
            referencedColumns: ["id"]
          },
        ]
      }
      sweep_actions: {
        Row: {
          count: number
          created_at: string
          id: number
          job: string
          organization_id: string
          outcome: string
          record_id: string | null
          subject: string | null
        }
        Insert: {
          count?: number
          created_at?: string
          id?: number
          job: string
          organization_id: string
          outcome: string
          record_id?: string | null
          subject?: string | null
        }
        Update: {
          count?: number
          created_at?: string
          id?: number
          job?: string
          organization_id?: string
          outcome?: string
          record_id?: string | null
          subject?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "sweep_actions_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      synced_discord_roles: {
        Row: {
          color: string
          id: string
          name: string
          organization_id: string
        }
        Insert: {
          color: string
          id: string
          name: string
          organization_id: string
        }
        Update: {
          color?: string
          id?: string
          name?: string
          organization_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "synced_discord_roles_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      treasury_accounts: {
        Row: {
          balance_cached: number
          created_at: string
          description: string | null
          drift_cached: number | null
          drift_checked_at: string | null
          drift_computed: number | null
          drift_seen_at: string | null
          first_run: boolean | null
          game_handle: string | null
          id: number
          is_active: boolean
          name: string
          organization_id: string
          type: string
          updated_at: string
        }
        Insert: {
          balance_cached?: number
          created_at?: string
          description?: string | null
          drift_cached?: number | null
          drift_checked_at?: string | null
          drift_computed?: number | null
          drift_seen_at?: string | null
          first_run?: boolean | null
          game_handle?: string | null
          id?: never
          is_active?: boolean
          name: string
          organization_id: string
          type?: string
          updated_at?: string
        }
        Update: {
          balance_cached?: number
          created_at?: string
          description?: string | null
          drift_cached?: number | null
          drift_checked_at?: string | null
          drift_computed?: number | null
          drift_seen_at?: string | null
          first_run?: boolean | null
          game_handle?: string | null
          id?: never
          is_active?: boolean
          name?: string
          organization_id?: string
          type?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "treasury_accounts_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      treasury_ledger_entries: {
        Row: {
          account_id: number
          amount: number
          approved_at: string | null
          approved_by_user_id: number | null
          category: string | null
          counterparty_text: string | null
          counterparty_user_id: number | null
          created_at: string
          created_by_user_id: number
          entry_type: string
          finished_request_id: string | null
          id: string
          memo: string | null
          notes: string | null
          operation_id: number | null
          operation_uuid: string | null
          organization_id: string
          related_entry_id: string | null
          related_inventory_id: number | null
          source: string | null
          source_id: string | null
          status: string
          transfer_group_id: string | null
          updated_at: string
        }
        Insert: {
          account_id: number
          amount: number
          approved_at?: string | null
          approved_by_user_id?: number | null
          category?: string | null
          counterparty_text?: string | null
          counterparty_user_id?: number | null
          created_at?: string
          created_by_user_id: number
          entry_type: string
          finished_request_id?: string | null
          id?: string
          memo?: string | null
          notes?: string | null
          operation_id?: number | null
          operation_uuid?: string | null
          organization_id: string
          related_entry_id?: string | null
          related_inventory_id?: number | null
          source?: string | null
          source_id?: string | null
          status?: string
          transfer_group_id?: string | null
          updated_at?: string
        }
        Update: {
          account_id?: number
          amount?: number
          approved_at?: string | null
          approved_by_user_id?: number | null
          category?: string | null
          counterparty_text?: string | null
          counterparty_user_id?: number | null
          created_at?: string
          created_by_user_id?: number
          entry_type?: string
          finished_request_id?: string | null
          id?: string
          memo?: string | null
          notes?: string | null
          operation_id?: number | null
          operation_uuid?: string | null
          organization_id?: string
          related_entry_id?: string | null
          related_inventory_id?: number | null
          source?: string | null
          source_id?: string | null
          status?: string
          transfer_group_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "treasury_ledger_entries_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "treasury_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "treasury_ledger_entries_approved_by_user_id_fkey"
            columns: ["approved_by_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "treasury_ledger_entries_counterparty_user_id_fkey"
            columns: ["counterparty_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "treasury_ledger_entries_created_by_user_id_fkey"
            columns: ["created_by_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "treasury_ledger_entries_operation_uuid_fkey"
            columns: ["operation_uuid"]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "treasury_ledger_entries_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "treasury_ledger_entries_related_entry_id_fkey"
            columns: ["related_entry_id"]
            isOneToOne: false
            referencedRelation: "treasury_ledger_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      treasury_statements: {
        Row: {
          accounts: Json
          close_note: string | null
          closed_at: string | null
          closed_by: number | null
          correction_account_id: number | null
          correction_entry_id: string | null
          difference: number
          entry_count: number
          filed_at: string
          filed_by: number | null
          game_handle: string
          id: string
          ledger_total: number
          organization_id: string
          reason: string | null
          request_id: string
          typed_total: number
        }
        Insert: {
          accounts: Json
          close_note?: string | null
          closed_at?: string | null
          closed_by?: number | null
          correction_account_id?: number | null
          correction_entry_id?: string | null
          difference: number
          entry_count: number
          filed_at?: string
          filed_by?: number | null
          game_handle: string
          id?: string
          ledger_total: number
          organization_id: string
          reason?: string | null
          request_id: string
          typed_total: number
        }
        Update: {
          accounts?: Json
          close_note?: string | null
          closed_at?: string | null
          closed_by?: number | null
          correction_account_id?: number | null
          correction_entry_id?: string | null
          difference?: number
          entry_count?: number
          filed_at?: string
          filed_by?: number | null
          game_handle?: string
          id?: string
          ledger_total?: number
          organization_id?: string
          reason?: string | null
          request_id?: string
          typed_total?: number
        }
        Relationships: [
          {
            foreignKeyName: "treasury_statements_closed_by_fkey"
            columns: ["organization_id", "closed_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "treasury_statements_correction_account_fkey"
            columns: ["organization_id", "correction_account_id"]
            isOneToOne: false
            referencedRelation: "treasury_accounts"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "treasury_statements_correction_entry_fkey"
            columns: ["organization_id", "correction_entry_id"]
            isOneToOne: false
            referencedRelation: "treasury_ledger_entries"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "treasury_statements_filed_by_fkey"
            columns: ["organization_id", "filed_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "treasury_statements_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      trusted_intel_feeds: {
        Row: {
          api_key: string
          created_at: string
          id: string
          inbound_max_clearance: number
          label: string
          last_pull_at: string | null
          last_pull_outcome: string | null
          last_synced_at: string | null
          organization_id: string
          partner_organization_id: string | null
          pull_claimed_at: string | null
          sync_bulletins: boolean
          sync_reports: boolean
          sync_warrants: boolean
          url: string
        }
        Insert: {
          api_key: string
          created_at?: string
          id?: string
          inbound_max_clearance?: number
          label: string
          last_pull_at?: string | null
          last_pull_outcome?: string | null
          last_synced_at?: string | null
          organization_id: string
          partner_organization_id?: string | null
          pull_claimed_at?: string | null
          sync_bulletins?: boolean
          sync_reports?: boolean
          sync_warrants?: boolean
          url: string
        }
        Update: {
          api_key?: string
          created_at?: string
          id?: string
          inbound_max_clearance?: number
          label?: string
          last_pull_at?: string | null
          last_pull_outcome?: string | null
          last_synced_at?: string | null
          organization_id?: string
          partner_organization_id?: string | null
          pull_claimed_at?: string | null
          sync_bulletins?: boolean
          sync_reports?: boolean
          sync_warrants?: boolean
          url?: string
        }
        Relationships: [
          {
            foreignKeyName: "trusted_intel_feeds_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      unit_posts: {
        Row: {
          author_id: number | null
          content: string
          created_at: string
          id: string
          pinned: boolean | null
          unit_id: number
        }
        Insert: {
          author_id?: number | null
          content: string
          created_at?: string
          id?: string
          pinned?: boolean | null
          unit_id: number
        }
        Update: {
          author_id?: number | null
          content?: string
          created_at?: string
          id?: string
          pinned?: boolean | null
          unit_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "unit_posts_author_id_fkey"
            columns: ["author_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "unit_posts_unit_id_fkey"
            columns: ["unit_id"]
            isOneToOne: false
            referencedRelation: "units"
            referencedColumns: ["id"]
          },
        ]
      }
      units: {
        Row: {
          banner_url: string | null
          description: string | null
          has_radio_channel: boolean
          id: number
          is_restricted: boolean
          leader_id: number | null
          linked_channel_id: string | null
          logo_url: string | null
          motto: string | null
          name: string
          organization_id: string
          parent_unit_id: number | null
          sort_order: number | null
        }
        Insert: {
          banner_url?: string | null
          description?: string | null
          has_radio_channel?: boolean
          id?: number
          is_restricted?: boolean
          leader_id?: number | null
          linked_channel_id?: string | null
          logo_url?: string | null
          motto?: string | null
          name: string
          organization_id: string
          parent_unit_id?: number | null
          sort_order?: number | null
        }
        Update: {
          banner_url?: string | null
          description?: string | null
          has_radio_channel?: boolean
          id?: number
          is_restricted?: boolean
          leader_id?: number | null
          linked_channel_id?: string | null
          logo_url?: string | null
          motto?: string | null
          name?: string
          organization_id?: string
          parent_unit_id?: number | null
          sort_order?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "units_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "units_parent_unit_id_fkey"
            columns: ["parent_unit_id"]
            isOneToOne: false
            referencedRelation: "units"
            referencedColumns: ["id"]
          },
        ]
      }
      user_certifications: {
        Row: {
          announced_at: string | null
          awarded_at: string
          awarded_by: number | null
          certification_id: number
          reviewed_at: string | null
          reviewed_by: number | null
          user_id: number
        }
        Insert: {
          announced_at?: string | null
          awarded_at?: string
          awarded_by?: number | null
          certification_id: number
          reviewed_at?: string | null
          reviewed_by?: number | null
          user_id: number
        }
        Update: {
          announced_at?: string | null
          awarded_at?: string
          awarded_by?: number | null
          certification_id?: number
          reviewed_at?: string | null
          reviewed_by?: number | null
          user_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "user_certifications_awarded_by_fkey"
            columns: ["awarded_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "user_certifications_certification_id_fkey"
            columns: ["certification_id"]
            isOneToOne: false
            referencedRelation: "certifications"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "user_certifications_reviewed_by_fkey"
            columns: ["reviewed_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "user_certifications_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      user_commendations: {
        Row: {
          awarded_at: string
          awarded_by: number | null
          commendation_id: number | null
          id: number
          operation_uuid: string | null
          reason: string
          reputation_value: number
          user_id: number | null
        }
        Insert: {
          awarded_at?: string
          awarded_by?: number | null
          commendation_id?: number | null
          id?: number
          operation_uuid?: string | null
          reason: string
          reputation_value?: number
          user_id?: number | null
        }
        Update: {
          awarded_at?: string
          awarded_by?: number | null
          commendation_id?: number | null
          id?: number
          operation_uuid?: string | null
          reason?: string
          reputation_value?: number
          user_id?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "user_commendations_awarded_by_fkey"
            columns: ["awarded_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "user_commendations_commendation_id_fkey"
            columns: ["commendation_id"]
            isOneToOne: false
            referencedRelation: "commendations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "user_commendations_operation_uuid_fkey"
            columns: ["operation_uuid"]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "user_commendations_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      user_hr_position_history: {
        Row: {
          assigned_by: number | null
          created_at: string
          end_reason: string | null
          ended_at: string | null
          id: number
          organization_id: string
          position_id: number | null
          position_label: string | null
          reason: string | null
          started_at: string
          user_id: number
        }
        Insert: {
          assigned_by?: number | null
          created_at?: string
          end_reason?: string | null
          ended_at?: string | null
          id?: never
          organization_id: string
          position_id?: number | null
          position_label?: string | null
          reason?: string | null
          started_at?: string
          user_id: number
        }
        Update: {
          assigned_by?: number | null
          created_at?: string
          end_reason?: string | null
          ended_at?: string | null
          id?: never
          organization_id?: string
          position_id?: number | null
          position_label?: string | null
          reason?: string | null
          started_at?: string
          user_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "user_hr_position_history_assigned_by_fkey"
            columns: ["assigned_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "user_hr_position_history_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "user_hr_position_history_position_id_fkey"
            columns: ["position_id"]
            isOneToOne: false
            referencedRelation: "personnel_positions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "user_hr_position_history_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      user_limiting_markers: {
        Row: {
          marker_id: number
          user_id: number
        }
        Insert: {
          marker_id: number
          user_id: number
        }
        Update: {
          marker_id?: number
          user_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "user_limiting_markers_marker_id_fkey"
            columns: ["marker_id"]
            isOneToOne: false
            referencedRelation: "security_limiting_markers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "user_limiting_markers_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      user_presence: {
        Row: {
          avatar_refreshed_at: string | null
          last_active_at: string | null
          organization_id: string | null
          user_id: number
        }
        Insert: {
          avatar_refreshed_at?: string | null
          last_active_at?: string | null
          organization_id?: string | null
          user_id: number
        }
        Update: {
          avatar_refreshed_at?: string | null
          last_active_at?: string | null
          organization_id?: string | null
          user_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "user_presence_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "user_presence_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      user_ships: {
        Row: {
          archive_reason: string | null
          archived_at: string | null
          archived_by: number | null
          berth_id: number | null
          claim_level: string
          condition: string | null
          cover_lti: boolean
          cover_told: number
          cover_until: string | null
          created_at: string | null
          custom_name: string | null
          id: number
          in_storage: boolean
          insurance_due_at: string | null
          insurance_opened_at: string | null
          is_primary: boolean | null
          lent_out: boolean
          loadout_notes: string | null
          org_owned: boolean
          organization_id: string
          ship_id: number
          status: Database["public"]["Enums"]["ship_status"]
          updated_at: string
          user_id: number
        }
        Insert: {
          archive_reason?: string | null
          archived_at?: string | null
          archived_by?: number | null
          berth_id?: number | null
          claim_level?: string
          condition?: string | null
          cover_lti?: boolean
          cover_told?: number
          cover_until?: string | null
          created_at?: string | null
          custom_name?: string | null
          id?: number
          in_storage?: boolean
          insurance_due_at?: string | null
          insurance_opened_at?: string | null
          is_primary?: boolean | null
          lent_out?: boolean
          loadout_notes?: string | null
          org_owned?: boolean
          organization_id: string
          ship_id: number
          status?: Database["public"]["Enums"]["ship_status"]
          updated_at?: string
          user_id: number
        }
        Update: {
          archive_reason?: string | null
          archived_at?: string | null
          archived_by?: number | null
          berth_id?: number | null
          claim_level?: string
          condition?: string | null
          cover_lti?: boolean
          cover_told?: number
          cover_until?: string | null
          created_at?: string | null
          custom_name?: string | null
          id?: number
          in_storage?: boolean
          insurance_due_at?: string | null
          insurance_opened_at?: string | null
          is_primary?: boolean | null
          lent_out?: boolean
          loadout_notes?: string | null
          org_owned?: boolean
          organization_id?: string
          ship_id?: number
          status?: Database["public"]["Enums"]["ship_status"]
          updated_at?: string
          user_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "user_ships_archived_by_fkey"
            columns: ["archived_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "user_ships_berth_fkey"
            columns: ["organization_id", "berth_id"]
            isOneToOne: false
            referencedRelation: "fleet_berths"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "user_ships_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "user_ships_ship_id_fkey"
            columns: ["ship_id"]
            isOneToOne: false
            referencedRelation: "platform_ships"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "user_ships_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      user_specializations: {
        Row: {
          specialization_id: number
          user_id: number
        }
        Insert: {
          specialization_id: number
          user_id: number
        }
        Update: {
          specialization_id?: number
          user_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "user_specializations_specialization_id_fkey"
            columns: ["specialization_id"]
            isOneToOne: false
            referencedRelation: "specialization_tags"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "user_specializations_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      users: {
        Row: {
          admin_notes: string | null
          auth_user_id: string | null
          avatar_refreshed_at: string | null
          avatar_url: string | null
          clearance_level_id: number | null
          clearance_reviewed_at: string | null
          created_at: string
          date_format: string | null
          deleted_at: string | null
          departed_at: string | null
          departed_by_id: number | null
          departed_reason: string | null
          discord_id: string
          discord_synced_at: string | null
          display_name: string | null
          former_member_no: number | null
          home_layout: Json | null
          id: number
          is_affiliate: boolean
          is_duty: boolean
          is_vip: boolean
          job_title: string | null
          last_active_at: string | null
          name: string
          organization_id: string
          personnel_notes: string | null
          position_id: number | null
          probation_end: string | null
          probation_start: string | null
          rank_id: number | null
          release_seen_version: string | null
          reputation: number
          role_id: number
          rsi_handle: string
          rsi_handle_pending: string | null
          rsi_verification_code: string | null
          secondary_position_id: number | null
          tenure_start_date: string | null
          timezone: string | null
          tokens_valid_from: string | null
          unit_id: number | null
          voice_channel_name: string | null
        }
        Insert: {
          admin_notes?: string | null
          auth_user_id?: string | null
          avatar_refreshed_at?: string | null
          avatar_url?: string | null
          clearance_level_id?: number | null
          clearance_reviewed_at?: string | null
          created_at?: string
          date_format?: string | null
          deleted_at?: string | null
          departed_at?: string | null
          departed_by_id?: number | null
          departed_reason?: string | null
          discord_id: string
          discord_synced_at?: string | null
          display_name?: string | null
          former_member_no?: number | null
          home_layout?: Json | null
          id?: number
          is_affiliate?: boolean
          is_duty?: boolean
          is_vip?: boolean
          job_title?: string | null
          last_active_at?: string | null
          name: string
          organization_id: string
          personnel_notes?: string | null
          position_id?: number | null
          probation_end?: string | null
          probation_start?: string | null
          rank_id?: number | null
          release_seen_version?: string | null
          reputation?: number
          role_id: number
          rsi_handle: string
          rsi_handle_pending?: string | null
          rsi_verification_code?: string | null
          secondary_position_id?: number | null
          tenure_start_date?: string | null
          timezone?: string | null
          tokens_valid_from?: string | null
          unit_id?: number | null
          voice_channel_name?: string | null
        }
        Update: {
          admin_notes?: string | null
          auth_user_id?: string | null
          avatar_refreshed_at?: string | null
          avatar_url?: string | null
          clearance_level_id?: number | null
          clearance_reviewed_at?: string | null
          created_at?: string
          date_format?: string | null
          deleted_at?: string | null
          departed_at?: string | null
          departed_by_id?: number | null
          departed_reason?: string | null
          discord_id?: string
          discord_synced_at?: string | null
          display_name?: string | null
          former_member_no?: number | null
          home_layout?: Json | null
          id?: number
          is_affiliate?: boolean
          is_duty?: boolean
          is_vip?: boolean
          job_title?: string | null
          last_active_at?: string | null
          name?: string
          organization_id?: string
          personnel_notes?: string | null
          position_id?: number | null
          probation_end?: string | null
          probation_start?: string | null
          rank_id?: number | null
          release_seen_version?: string | null
          reputation?: number
          role_id?: number
          rsi_handle?: string
          rsi_handle_pending?: string | null
          rsi_verification_code?: string | null
          secondary_position_id?: number | null
          tenure_start_date?: string | null
          timezone?: string | null
          tokens_valid_from?: string | null
          unit_id?: number | null
          voice_channel_name?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "users_clearance_level_id_fkey"
            columns: ["clearance_level_id"]
            isOneToOne: false
            referencedRelation: "security_clearances"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "users_departed_by_id_fkey"
            columns: ["departed_by_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "users_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "users_position_id_fkey"
            columns: ["position_id"]
            isOneToOne: false
            referencedRelation: "personnel_positions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "users_rank_id_fkey"
            columns: ["rank_id"]
            isOneToOne: false
            referencedRelation: "ranks"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "users_role_id_fkey"
            columns: ["role_id"]
            isOneToOne: false
            referencedRelation: "roles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "users_secondary_position_id_fkey"
            columns: ["secondary_position_id"]
            isOneToOne: false
            referencedRelation: "personnel_positions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "users_unit_id_fkey"
            columns: ["unit_id"]
            isOneToOne: false
            referencedRelation: "units"
            referencedColumns: ["id"]
          },
        ]
      }
      warehouse_catalog: {
        Row: {
          archived_at: string | null
          category: string
          created_at: string
          description: string | null
          id: number
          name: string
          organization_id: string
          platform_commodity_id: number | null
          price_per_unit_uec: number | null
          price_set_at: string | null
          quality_label: string | null
          unit: string
          updated_at: string
        }
        Insert: {
          archived_at?: string | null
          category: string
          created_at?: string
          description?: string | null
          id?: never
          name: string
          organization_id: string
          platform_commodity_id?: number | null
          price_per_unit_uec?: number | null
          price_set_at?: string | null
          quality_label?: string | null
          unit?: string
          updated_at?: string
        }
        Update: {
          archived_at?: string | null
          category?: string
          created_at?: string
          description?: string | null
          id?: never
          name?: string
          organization_id?: string
          platform_commodity_id?: number | null
          price_per_unit_uec?: number | null
          price_set_at?: string | null
          quality_label?: string | null
          unit?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "warehouse_catalog_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "warehouse_catalog_platform_commodity_id_fkey"
            columns: ["platform_commodity_id"]
            isOneToOne: false
            referencedRelation: "warehouse_platform_commodities"
            referencedColumns: ["id"]
          },
        ]
      }
      warehouse_movements: {
        Row: {
          actor_user_id: number
          created_at: string
          delta: number
          era_id: number | null
          id: string
          notes: string | null
          organization_id: string
          reason: string
          related_contract_id: string | null
          related_movement_id: string | null
          related_request_id: string | null
          related_stage_id: number | null
          stock_id: number
        }
        Insert: {
          actor_user_id: number
          created_at?: string
          delta: number
          era_id?: number | null
          id?: string
          notes?: string | null
          organization_id: string
          reason: string
          related_contract_id?: string | null
          related_movement_id?: string | null
          related_request_id?: string | null
          related_stage_id?: number | null
          stock_id: number
        }
        Update: {
          actor_user_id?: number
          created_at?: string
          delta?: number
          era_id?: number | null
          id?: string
          notes?: string | null
          organization_id?: string
          reason?: string
          related_contract_id?: string | null
          related_movement_id?: string | null
          related_request_id?: string | null
          related_stage_id?: number | null
          stock_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "warehouse_movements_actor_user_id_fkey"
            columns: ["actor_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "warehouse_movements_era_id_fkey"
            columns: ["era_id"]
            isOneToOne: false
            referencedRelation: "org_eras"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "warehouse_movements_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "warehouse_movements_related_contract_id_fkey"
            columns: ["related_contract_id"]
            isOneToOne: false
            referencedRelation: "marketplace_contracts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "warehouse_movements_related_movement_id_fkey"
            columns: ["related_movement_id"]
            isOneToOne: false
            referencedRelation: "warehouse_movements"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "warehouse_movements_related_request_fk"
            columns: ["related_request_id"]
            isOneToOne: false
            referencedRelation: "warehouse_requests"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "warehouse_movements_related_stage_fkey"
            columns: ["related_stage_id"]
            isOneToOne: false
            referencedRelation: "marketplace_contract_milestones"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "warehouse_movements_stock_id_fkey"
            columns: ["stock_id"]
            isOneToOne: false
            referencedRelation: "v_warehouse_stock_with_qty"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "warehouse_movements_stock_id_fkey"
            columns: ["stock_id"]
            isOneToOne: false
            referencedRelation: "warehouse_stock"
            referencedColumns: ["id"]
          },
        ]
      }
      warehouse_platform_categories: {
        Row: {
          created_at: string
          display_name: string
          id: number
          is_hidden: boolean
          slug: string
          sort_order: number
          uex_kind: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          display_name: string
          id?: never
          is_hidden?: boolean
          slug: string
          sort_order?: number
          uex_kind: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          display_name?: string
          id?: never
          is_hidden?: boolean
          slug?: string
          sort_order?: number
          uex_kind?: string
          updated_at?: string
        }
        Relationships: []
      }
      warehouse_platform_commodities: {
        Row: {
          code: string | null
          created_at: string
          external_id: number
          external_uuid: string | null
          id: number
          is_available: boolean | null
          is_available_live: boolean | null
          is_buggy: boolean | null
          is_buyable: boolean | null
          is_explosive: boolean | null
          is_extractable: boolean | null
          is_fuel: boolean | null
          is_harvestable: boolean | null
          is_illegal: boolean | null
          is_inert: boolean | null
          is_mineral: boolean | null
          is_pure: boolean | null
          is_raw: boolean | null
          is_refinable: boolean | null
          is_refined: boolean | null
          is_sellable: boolean | null
          is_temporary: boolean | null
          is_visible: boolean | null
          is_volatile_qt: boolean | null
          is_volatile_time: boolean | null
          kind: string | null
          last_synced_at: string | null
          name: string
          platform_category_id: number | null
          price_buy: number | null
          price_sell: number | null
          slug: string
          uex_date_added: number | null
          uex_date_modified: number | null
          updated_at: string
          weight_scu: number | null
          wiki_url: string | null
        }
        Insert: {
          code?: string | null
          created_at?: string
          external_id: number
          external_uuid?: string | null
          id?: never
          is_available?: boolean | null
          is_available_live?: boolean | null
          is_buggy?: boolean | null
          is_buyable?: boolean | null
          is_explosive?: boolean | null
          is_extractable?: boolean | null
          is_fuel?: boolean | null
          is_harvestable?: boolean | null
          is_illegal?: boolean | null
          is_inert?: boolean | null
          is_mineral?: boolean | null
          is_pure?: boolean | null
          is_raw?: boolean | null
          is_refinable?: boolean | null
          is_refined?: boolean | null
          is_sellable?: boolean | null
          is_temporary?: boolean | null
          is_visible?: boolean | null
          is_volatile_qt?: boolean | null
          is_volatile_time?: boolean | null
          kind?: string | null
          last_synced_at?: string | null
          name: string
          platform_category_id?: number | null
          price_buy?: number | null
          price_sell?: number | null
          slug: string
          uex_date_added?: number | null
          uex_date_modified?: number | null
          updated_at?: string
          weight_scu?: number | null
          wiki_url?: string | null
        }
        Update: {
          code?: string | null
          created_at?: string
          external_id?: number
          external_uuid?: string | null
          id?: never
          is_available?: boolean | null
          is_available_live?: boolean | null
          is_buggy?: boolean | null
          is_buyable?: boolean | null
          is_explosive?: boolean | null
          is_extractable?: boolean | null
          is_fuel?: boolean | null
          is_harvestable?: boolean | null
          is_illegal?: boolean | null
          is_inert?: boolean | null
          is_mineral?: boolean | null
          is_pure?: boolean | null
          is_raw?: boolean | null
          is_refinable?: boolean | null
          is_refined?: boolean | null
          is_sellable?: boolean | null
          is_temporary?: boolean | null
          is_visible?: boolean | null
          is_volatile_qt?: boolean | null
          is_volatile_time?: boolean | null
          kind?: string | null
          last_synced_at?: string | null
          name?: string
          platform_category_id?: number | null
          price_buy?: number | null
          price_sell?: number | null
          slug?: string
          uex_date_added?: number | null
          uex_date_modified?: number | null
          updated_at?: string
          weight_scu?: number | null
          wiki_url?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "warehouse_platform_commodities_platform_category_id_fkey"
            columns: ["platform_category_id"]
            isOneToOne: false
            referencedRelation: "warehouse_platform_categories"
            referencedColumns: ["id"]
          },
        ]
      }
      warehouse_requests: {
        Row: {
          alliance_term_id: string | null
          approved_at: string | null
          approved_by_user_id: number | null
          approved_quantity: number | null
          blueprint_request_id: number | null
          created_at: string
          denial_reason: string | null
          fulfilled_at: string | null
          fulfilled_movement_id: string | null
          id: string
          organization_id: string
          reason_category: string
          reason_notes: string | null
          requested_by_user_id: number | null
          requested_quantity: number
          requester_label: string | null
          requester_org_id: string | null
          status: string
          stock_id: number
          updated_at: string
        }
        Insert: {
          alliance_term_id?: string | null
          approved_at?: string | null
          approved_by_user_id?: number | null
          approved_quantity?: number | null
          blueprint_request_id?: number | null
          created_at?: string
          denial_reason?: string | null
          fulfilled_at?: string | null
          fulfilled_movement_id?: string | null
          id?: string
          organization_id: string
          reason_category: string
          reason_notes?: string | null
          requested_by_user_id?: number | null
          requested_quantity: number
          requester_label?: string | null
          requester_org_id?: string | null
          status?: string
          stock_id: number
          updated_at?: string
        }
        Update: {
          alliance_term_id?: string | null
          approved_at?: string | null
          approved_by_user_id?: number | null
          approved_quantity?: number | null
          blueprint_request_id?: number | null
          created_at?: string
          denial_reason?: string | null
          fulfilled_at?: string | null
          fulfilled_movement_id?: string | null
          id?: string
          organization_id?: string
          reason_category?: string
          reason_notes?: string | null
          requested_by_user_id?: number | null
          requested_quantity?: number
          requester_label?: string | null
          requester_org_id?: string | null
          status?: string
          stock_id?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "warehouse_requests_alliance_term_fkey"
            columns: ["organization_id", "alliance_term_id", "requester_org_id"]
            isOneToOne: false
            referencedRelation: "alliance_terms"
            referencedColumns: ["organization_id", "id", "partner_org_id"]
          },
          {
            foreignKeyName: "warehouse_requests_approved_by_user_id_fkey"
            columns: ["approved_by_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "warehouse_requests_blueprint_request_fkey"
            columns: ["organization_id", "blueprint_request_id"]
            isOneToOne: false
            referencedRelation: "blueprint_requests"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "warehouse_requests_fulfilled_movement_id_fkey"
            columns: ["fulfilled_movement_id"]
            isOneToOne: false
            referencedRelation: "warehouse_movements"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "warehouse_requests_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "warehouse_requests_requested_by_user_id_fkey"
            columns: ["requested_by_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "warehouse_requests_stock_id_fkey"
            columns: ["stock_id"]
            isOneToOne: false
            referencedRelation: "v_warehouse_stock_with_qty"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "warehouse_requests_stock_id_fkey"
            columns: ["stock_id"]
            isOneToOne: false
            referencedRelation: "warehouse_stock"
            referencedColumns: ["id"]
          },
        ]
      }
      warehouse_stock: {
        Row: {
          catalog_id: number
          created_at: string
          id: number
          location_id: number
          min_level: number | null
          min_level_set_at: string | null
          min_level_set_by_id: number | null
          notes: string | null
          organization_id: string
          updated_at: string
        }
        Insert: {
          catalog_id: number
          created_at?: string
          id?: never
          location_id: number
          min_level?: number | null
          min_level_set_at?: string | null
          min_level_set_by_id?: number | null
          notes?: string | null
          organization_id: string
          updated_at?: string
        }
        Update: {
          catalog_id?: number
          created_at?: string
          id?: never
          location_id?: number
          min_level?: number | null
          min_level_set_at?: string | null
          min_level_set_by_id?: number | null
          notes?: string | null
          organization_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "warehouse_stock_catalog_id_fkey"
            columns: ["catalog_id"]
            isOneToOne: false
            referencedRelation: "warehouse_catalog"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "warehouse_stock_location_id_fkey"
            columns: ["location_id"]
            isOneToOne: false
            referencedRelation: "quartermaster_locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "warehouse_stock_min_level_set_by_id_fkey"
            columns: ["min_level_set_by_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "warehouse_stock_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      warrant_limiting_markers: {
        Row: {
          marker_id: number
          organization_id: string
          warrant_id: string
        }
        Insert: {
          marker_id: number
          organization_id: string
          warrant_id: string
        }
        Update: {
          marker_id?: number
          organization_id?: string
          warrant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "warrant_limiting_markers_marker_id_fkey"
            columns: ["organization_id", "marker_id"]
            isOneToOne: false
            referencedRelation: "security_limiting_markers"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "warrant_limiting_markers_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "warrant_limiting_markers_warrant_id_fkey"
            columns: ["organization_id", "warrant_id"]
            isOneToOne: false
            referencedRelation: "warrants"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      warrant_notes: {
        Row: {
          author_id: number | null
          content: string
          created_at: string
          id: number
          warrant_id: string
        }
        Insert: {
          author_id?: number | null
          content: string
          created_at?: string
          id?: never
          warrant_id: string
        }
        Update: {
          author_id?: number | null
          content?: string
          created_at?: string
          id?: never
          warrant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "warrant_notes_author_id_fkey"
            columns: ["author_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "warrant_notes_warrant_id_fkey"
            columns: ["warrant_id"]
            isOneToOne: false
            referencedRelation: "warrants"
            referencedColumns: ["id"]
          },
        ]
      }
      warrants: {
        Row: {
          action: Database["public"]["Enums"]["warrant_action"]
          claimed_at: string | null
          claimed_by: number | null
          classification_level: number
          closed_at: string | null
          closed_by: number | null
          closed_reason: string | null
          created_at: string
          external_id: string | null
          id: string
          instruction: string | null
          issued_by: number | null
          notes: string | null
          organization_id: string
          reason: string
          review_due_at: string | null
          review_flagged_at: string | null
          severity: string | null
          source_feed_id: string | null
          source_label: string | null
          status: Database["public"]["Enums"]["warrant_status"]
          subject_id: string | null
          target_rsi_handle: string
          uec_reward: number
          updated_at: string
        }
        Insert: {
          action: Database["public"]["Enums"]["warrant_action"]
          claimed_at?: string | null
          claimed_by?: number | null
          classification_level?: number
          closed_at?: string | null
          closed_by?: number | null
          closed_reason?: string | null
          created_at?: string
          external_id?: string | null
          id?: string
          instruction?: string | null
          issued_by?: number | null
          notes?: string | null
          organization_id: string
          reason: string
          review_due_at?: string | null
          review_flagged_at?: string | null
          severity?: string | null
          source_feed_id?: string | null
          source_label?: string | null
          status?: Database["public"]["Enums"]["warrant_status"]
          subject_id?: string | null
          target_rsi_handle: string
          uec_reward: number
          updated_at?: string
        }
        Update: {
          action?: Database["public"]["Enums"]["warrant_action"]
          claimed_at?: string | null
          claimed_by?: number | null
          classification_level?: number
          closed_at?: string | null
          closed_by?: number | null
          closed_reason?: string | null
          created_at?: string
          external_id?: string | null
          id?: string
          instruction?: string | null
          issued_by?: number | null
          notes?: string | null
          organization_id?: string
          reason?: string
          review_due_at?: string | null
          review_flagged_at?: string | null
          severity?: string | null
          source_feed_id?: string | null
          source_label?: string | null
          status?: Database["public"]["Enums"]["warrant_status"]
          subject_id?: string | null
          target_rsi_handle?: string
          uec_reward?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "warrants_claimed_by_fkey"
            columns: ["claimed_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "warrants_closed_by_fkey"
            columns: ["closed_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "warrants_issued_by_fkey"
            columns: ["issued_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "warrants_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "warrants_source_feed_id_fkey"
            columns: ["source_feed_id"]
            isOneToOne: false
            referencedRelation: "trusted_intel_feeds"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "warrants_subject_fkey"
            columns: ["organization_id", "subject_id"]
            isOneToOne: false
            referencedRelation: "intel_subjects"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      wiki_page_contributors: {
        Row: {
          first_at: string
          last_at: string
          organization_id: string
          page_id: string
          seeded: boolean
          user_id: number
        }
        Insert: {
          first_at?: string
          last_at?: string
          organization_id: string
          page_id: string
          seeded?: boolean
          user_id: number
        }
        Update: {
          first_at?: string
          last_at?: string
          organization_id?: string
          page_id?: string
          seeded?: boolean
          user_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "wiki_page_contributors_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "wiki_page_contributors_page_fkey"
            columns: ["organization_id", "page_id"]
            isOneToOne: false
            referencedRelation: "wiki_pages"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "wiki_page_contributors_user_fkey"
            columns: ["organization_id", "user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      wiki_page_drafts: {
        Row: {
          base_updated_at: string | null
          content: Json
          id: string
          organization_id: string
          page_id: string | null
          parent_page_id: string | null
          saved_at: string
          seen_caveats: number[] | null
          seen_level: number | null
          template: string
          title: string | null
          user_id: number
        }
        Insert: {
          base_updated_at?: string | null
          content?: Json
          id?: string
          organization_id: string
          page_id?: string | null
          parent_page_id?: string | null
          saved_at?: string
          seen_caveats?: number[] | null
          seen_level?: number | null
          template?: string
          title?: string | null
          user_id: number
        }
        Update: {
          base_updated_at?: string | null
          content?: Json
          id?: string
          organization_id?: string
          page_id?: string | null
          parent_page_id?: string | null
          saved_at?: string
          seen_caveats?: number[] | null
          seen_level?: number | null
          template?: string
          title?: string | null
          user_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "wiki_page_drafts_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "wiki_page_drafts_page_fkey"
            columns: ["organization_id", "page_id"]
            isOneToOne: false
            referencedRelation: "wiki_pages"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "wiki_page_drafts_parent_fkey"
            columns: ["organization_id", "parent_page_id"]
            isOneToOne: false
            referencedRelation: "wiki_pages"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "wiki_page_drafts_user_fkey"
            columns: ["organization_id", "user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      wiki_page_edit_claims: {
        Row: {
          heartbeat_at: string
          organization_id: string
          page_id: string
          user_id: number
        }
        Insert: {
          heartbeat_at?: string
          organization_id: string
          page_id: string
          user_id: number
        }
        Update: {
          heartbeat_at?: string
          organization_id?: string
          page_id?: string
          user_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "wiki_page_edit_claims_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "wiki_page_edit_claims_page_fkey"
            columns: ["organization_id", "page_id"]
            isOneToOne: false
            referencedRelation: "wiki_pages"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "wiki_page_edit_claims_user_fkey"
            columns: ["organization_id", "user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      wiki_page_limiting_markers: {
        Row: {
          marker_id: number
          page_id: string
        }
        Insert: {
          marker_id: number
          page_id: string
        }
        Update: {
          marker_id?: number
          page_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "wiki_page_limiting_markers_marker_id_fkey"
            columns: ["marker_id"]
            isOneToOne: false
            referencedRelation: "security_limiting_markers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "wiki_page_limiting_markers_page_id_fkey"
            columns: ["page_id"]
            isOneToOne: false
            referencedRelation: "wiki_pages"
            referencedColumns: ["id"]
          },
        ]
      }
      wiki_page_links: {
        Row: {
          created_at: string
          from_id: string
          from_kind: string
          from_page_id: string | null
          id: number
          label: string | null
          nid: string
          organization_id: string
          removed: boolean
          required: boolean
          to_id: string | null
          to_kind: string
        }
        Insert: {
          created_at?: string
          from_id: string
          from_kind: string
          from_page_id?: string | null
          id?: never
          label?: string | null
          nid: string
          organization_id: string
          removed?: boolean
          required?: boolean
          to_id?: string | null
          to_kind: string
        }
        Update: {
          created_at?: string
          from_id?: string
          from_kind?: string
          from_page_id?: string | null
          id?: never
          label?: string | null
          nid?: string
          organization_id?: string
          removed?: boolean
          required?: boolean
          to_id?: string | null
          to_kind?: string
        }
        Relationships: [
          {
            foreignKeyName: "wiki_page_links_from_page_fkey"
            columns: ["organization_id", "from_page_id"]
            isOneToOne: false
            referencedRelation: "wiki_pages"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "wiki_page_links_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      wiki_page_marks: {
        Row: {
          created_at: string
          kind: string
          note: string | null
          organization_id: string
          page_id: string
          reason: string | null
          user_id: number
        }
        Insert: {
          created_at?: string
          kind: string
          note?: string | null
          organization_id: string
          page_id: string
          reason?: string | null
          user_id: number
        }
        Update: {
          created_at?: string
          kind?: string
          note?: string | null
          organization_id?: string
          page_id?: string
          reason?: string | null
          user_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "wiki_page_marks_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "wiki_page_marks_page_fkey"
            columns: ["organization_id", "page_id"]
            isOneToOne: false
            referencedRelation: "wiki_pages"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "wiki_page_marks_user_fkey"
            columns: ["organization_id", "user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      wiki_page_sections: {
        Row: {
          body_text: string
          heading: string | null
          heading_id: string | null
          ord: number
          organization_id: string
          page_id: string
          search_tsv: unknown
        }
        Insert: {
          body_text?: string
          heading?: string | null
          heading_id?: string | null
          ord: number
          organization_id: string
          page_id: string
          search_tsv?: unknown
        }
        Update: {
          body_text?: string
          heading?: string | null
          heading_id?: string | null
          ord?: number
          organization_id?: string
          page_id?: string
          search_tsv?: unknown
        }
        Relationships: [
          {
            foreignKeyName: "wiki_page_sections_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "wiki_page_sections_page_fkey"
            columns: ["organization_id", "page_id"]
            isOneToOne: false
            referencedRelation: "wiki_pages"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      wiki_pages: {
        Row: {
          checked_at: string | null
          checked_by_id: number | null
          classification_level: number | null
          content: Json | null
          cover_image_url: string | null
          created_at: string
          created_by_id: number | null
          doctrine_status: string | null
          excerpt: string
          facts: Json
          help_answers: string[]
          help_screen: string | null
          helped_count: number
          id: string
          menu_structure_locked: boolean
          organization_id: string
          parent_page_id: string | null
          reading_minutes: number | null
          search_tsv: unknown
          show_in_help: boolean
          slug: string
          sort_order: number | null
          stale_count: number
          stale_told_at: string | null
          summary: string | null
          template: string
          title: string
          updated_at: string
          updated_by_id: number | null
          word_count: number
        }
        Insert: {
          checked_at?: string | null
          checked_by_id?: number | null
          classification_level?: number | null
          content?: Json | null
          cover_image_url?: string | null
          created_at?: string
          created_by_id?: number | null
          doctrine_status?: string | null
          excerpt?: string
          facts?: Json
          help_answers?: string[]
          help_screen?: string | null
          helped_count?: number
          id?: string
          menu_structure_locked?: boolean
          organization_id: string
          parent_page_id?: string | null
          reading_minutes?: number | null
          search_tsv?: unknown
          show_in_help?: boolean
          slug: string
          sort_order?: number | null
          stale_count?: number
          stale_told_at?: string | null
          summary?: string | null
          template?: string
          title: string
          updated_at?: string
          updated_by_id?: number | null
          word_count?: number
        }
        Update: {
          checked_at?: string | null
          checked_by_id?: number | null
          classification_level?: number | null
          content?: Json | null
          cover_image_url?: string | null
          created_at?: string
          created_by_id?: number | null
          doctrine_status?: string | null
          excerpt?: string
          facts?: Json
          help_answers?: string[]
          help_screen?: string | null
          helped_count?: number
          id?: string
          menu_structure_locked?: boolean
          organization_id?: string
          parent_page_id?: string | null
          reading_minutes?: number | null
          search_tsv?: unknown
          show_in_help?: boolean
          slug?: string
          sort_order?: number | null
          stale_count?: number
          stale_told_at?: string | null
          summary?: string | null
          template?: string
          title?: string
          updated_at?: string
          updated_by_id?: number | null
          word_count?: number
        }
        Relationships: [
          {
            foreignKeyName: "wiki_pages_checked_by_id_fkey"
            columns: ["organization_id", "checked_by_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "wiki_pages_created_by_id_fkey"
            columns: ["created_by_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "wiki_pages_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "wiki_pages_parent_page_id_fkey"
            columns: ["parent_page_id"]
            isOneToOne: false
            referencedRelation: "wiki_pages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "wiki_pages_updated_by_id_fkey"
            columns: ["updated_by_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      wiki_path_progress: {
        Row: {
          completed_at: string
          organization_id: string
          path_page_id: string
          step_page_id: string
          user_id: number
        }
        Insert: {
          completed_at?: string
          organization_id: string
          path_page_id: string
          step_page_id: string
          user_id: number
        }
        Update: {
          completed_at?: string
          organization_id?: string
          path_page_id?: string
          step_page_id?: string
          user_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "wiki_path_progress_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "wiki_path_progress_path_fkey"
            columns: ["organization_id", "path_page_id"]
            isOneToOne: false
            referencedRelation: "wiki_pages"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "wiki_path_progress_step_fkey"
            columns: ["organization_id", "step_page_id"]
            isOneToOne: false
            referencedRelation: "wiki_pages"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "wiki_path_progress_user_fkey"
            columns: ["organization_id", "user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
    }
    Views: {
      user_position_history_unified: {
        Row: {
          end_reason: string | null
          ended_at: string | null
          id: number | null
          kind: string | null
          organization_id: string | null
          position_description: string | null
          position_icon: string | null
          position_id: number | null
          position_name: string | null
          started_at: string | null
          user_id: number | null
        }
        Relationships: []
      }
      v_qm_inventory_with_qty: {
        Row: {
          catalog_id: number | null
          condition: string | null
          custom_name: string | null
          id: number | null
          is_archived: boolean | null
          last_counted_at: string | null
          location_id: number | null
          organization_id: string | null
          quantity_held: number | null
          quantity_on_hand: number | null
          quantity_on_issue: number | null
        }
        Insert: {
          catalog_id?: number | null
          condition?: string | null
          custom_name?: string | null
          id?: number | null
          is_archived?: boolean | null
          last_counted_at?: never
          location_id?: number | null
          organization_id?: string | null
          quantity_held?: never
          quantity_on_hand?: never
          quantity_on_issue?: never
        }
        Update: {
          catalog_id?: number | null
          condition?: string | null
          custom_name?: string | null
          id?: number | null
          is_archived?: boolean | null
          last_counted_at?: never
          location_id?: number | null
          organization_id?: string | null
          quantity_held?: never
          quantity_on_hand?: never
          quantity_on_issue?: never
        }
        Relationships: [
          {
            foreignKeyName: "quartermaster_inventory_catalog_id_fkey"
            columns: ["catalog_id"]
            isOneToOne: false
            referencedRelation: "quartermaster_catalog"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quartermaster_inventory_location_id_fkey"
            columns: ["location_id"]
            isOneToOne: false
            referencedRelation: "quartermaster_locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quartermaster_inventory_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      v_warehouse_stock_with_qty: {
        Row: {
          catalog_id: number | null
          created_at: string | null
          id: number | null
          last_counted_at: string | null
          location_id: number | null
          min_level: number | null
          notes: string | null
          organization_id: string | null
          quantity_on_hand: number | null
          quantity_reserved: number | null
          updated_at: string | null
        }
        Insert: {
          catalog_id?: number | null
          created_at?: string | null
          id?: number | null
          last_counted_at?: never
          location_id?: number | null
          min_level?: number | null
          notes?: string | null
          organization_id?: string | null
          quantity_on_hand?: never
          quantity_reserved?: never
          updated_at?: string | null
        }
        Update: {
          catalog_id?: number | null
          created_at?: string | null
          id?: number | null
          last_counted_at?: never
          location_id?: number | null
          min_level?: number | null
          notes?: string | null
          organization_id?: string | null
          quantity_on_hand?: never
          quantity_reserved?: never
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "warehouse_stock_catalog_id_fkey"
            columns: ["catalog_id"]
            isOneToOne: false
            referencedRelation: "warehouse_catalog"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "warehouse_stock_location_id_fkey"
            columns: ["location_id"]
            isOneToOne: false
            referencedRelation: "quartermaster_locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "warehouse_stock_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Functions: {
      academy_cert_currency: {
        Args: { p_client_role: number; p_now?: string; p_org: string }
        Returns: {
          certification_id: number
          due_soon: number
          earliest_due: string
          holders: number
          lapsed: number
          refresh_months: number
        }[]
      }
      academy_cert_due_page: {
        Args: {
          p_after_due: string
          p_after_user: number
          p_cert: number
          p_client_role: number
          p_limit: number
          p_now?: string
          p_org: string
          p_state: string
        }
        Returns: {
          awarded_at: string
          due_at: string
          lapsed: boolean
          member_id: number
          reviewed_at: string
        }[]
      }
      academy_claim_seat: {
        Args: {
          p_assigned_by: number
          p_org: string
          p_session_id: string
          p_source: string
          p_student_id: number
        }
        Returns: number
      }
      academy_claim_seat_keep: {
        Args: {
          p_assigned_by: number
          p_org: string
          p_session_id: string
          p_source: string
          p_student_id: number
        }
        Returns: number
      }
      academy_records_working: {
        Args: { p_client_role: number; p_now?: string; p_org: string }
        Returns: Json
      }
      academy_set_delivery: {
        Args: {
          p_actor: number
          p_course: string
          p_delivery: string
          p_now?: string
          p_org: string
        }
        Returns: Json
      }
      add_cost_to_operation: {
        Args: { amount_to_add: number; op_id: string }
        Returns: undefined
      }
      add_uec_to_operation: {
        Args: { amount_to_add: number; op_id: string }
        Returns: undefined
      }
      admin_adjust_reputation: {
        Args: {
          admin_id_in: number
          new_reputation_in: number
          reason_in: string
          user_id_in: number
        }
        Returns: undefined
      }
      blueprint_ask_materials: {
        Args: { p_actor: number; p_craft: number; p_org: string; p_takes: Json }
        Returns: Json
      }
      blueprint_set_materials: {
        Args: { p_blueprint: number; p_lines: Json; p_org: string }
        Returns: Json
      }
      bulk_add_intel_tags: {
        Args: { p_org_id: string; p_report_ids: string[]; p_tags: string[] }
        Returns: string[]
      }
      cron_minute_due: { Args: { p_checks: Json }; Returns: string[] }
      cron_minute_hold: {
        Args: { p_checks: Json; p_leases: Json; p_now: string; p_worker_id: string }
        Returns: Json
      }
      diplomatic_inbox_heads: {
        Args: {
          p_after: string
          p_limit: number
          p_match: string
          p_org: string
          p_user: number
        }
        Returns: {
          conversation_id: string
          latest_at: string
          latest_from_us: boolean
          latest_id: string
          partner_org_id: string
          unread: number
        }[]
      }
      duty_leave_crew: {
        Args: { p_now?: string; p_org: string; p_shift: string }
        Returns: Json
      }
      duty_move_to_crew: {
        Args: {
          p_callsign: string
          p_capability: string
          p_element: string
          p_net: string
          p_now?: string
          p_org: string
          p_seat: string
          p_shift: string
        }
        Returns: Json
      }
      duty_take_watch: {
        Args: {
          p_holder: number
          p_now?: string
          p_org: string
          p_taker: number
          p_watch: string
        }
        Returns: string
      }
      duty_task_element: {
        Args: {
          p_by: number
          p_element: string
          p_now?: string
          p_org: string
          p_request: string
        }
        Returns: number[]
      }
      eam_reach_counts: {
        Args: {
          p_cap: number
          p_on_net?: number[]
          p_org: string
          p_role_ids: number[]
          p_sender: number
          p_wing?: boolean
        }
        Returns: {
          no_push_no_net: number
          on_net: number
          over_cap: number
          push_devices: number
          push_people: number
          recipients: number
        }[]
      }
      eam_send: {
        Args: {
          p_body: string
          p_cap: number
          p_inflight_secs: number
          p_merge_secs: number
          p_operation?: string
          p_org: string
          p_request: string
          p_role_ids: number[]
          p_sender: number
          p_template?: string
          p_wing?: boolean
        }
        Returns: {
          head_id: string
          heads_last_hour: number
          line_id: string
          merged: boolean
          over_cap: number
          recipient_ids: number[]
          recipients: number
          replayed: boolean
          rev: number
        }[]
      }
      eam_stand_down: {
        Args: {
          p_actor: number
          p_body: string
          p_head: string
          p_live_secs: number
          p_org: string
          p_request: string
        }
        Returns: {
          line_id: string
          recipient_ids: number[]
          replayed: boolean
          rev: number
        }[]
      }
      finance_approve_entry: {
        Args: { p_approver_id: number; p_entry_id: string }
        Returns: number
      }
      finance_archive_account: {
        Args: { p_account: number; p_org: string }
        Returns: string
      }
      finance_clear_archived_balance: {
        Args: {
          p_account: number
          p_actor: number
          p_balance: number
          p_counterparty: string
          p_org: string
          p_reason: string
          p_request: string
          p_to: number
        }
        Returns: {
          entry_id: string
          outcome: string
        }[]
      }
      finance_commitments: {
        Args: { p_org: string }
        Returns: {
          entries: number
          entry_type: string
          oldest: string
          operation_uuid: string
          source: string
          source_id: string
          total: number
        }[]
      }
      finance_drift_check: {
        Args: { p_after: number; p_limit: number; p_org: string }
        Returns: Json
      }
      finance_file_statement: {
        Args: {
          p_account: number
          p_actor: number
          p_handle: string
          p_ledger_total: number
          p_notes: string
          p_org: string
          p_reason: string
          p_request: string
          p_typed: number
        }
        Returns: {
          entry_id: string
          outcome: string
          statement_id: string
        }[]
      }
      finance_ledger_search: {
        Args: {
          p_members: number[]
          p_ops: string[]
          p_org: string
          p_pattern: string
          p_scope: string
          p_viewer: number
        }
        Returns: {
          account_id: number
          amount: number
          approved_at: string | null
          approved_by_user_id: number | null
          category: string | null
          counterparty_text: string | null
          counterparty_user_id: number | null
          created_at: string
          created_by_user_id: number
          entry_type: string
          finished_request_id: string | null
          id: string
          memo: string | null
          notes: string | null
          operation_id: number | null
          operation_uuid: string | null
          organization_id: string
          related_entry_id: string | null
          related_inventory_id: number | null
          source: string | null
          source_id: string | null
          status: string
          transfer_group_id: string | null
          updated_at: string
        }[]
        SetofOptions: {
          from: "*"
          to: "treasury_ledger_entries"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      finance_overview_stats: {
        Args: { p_org_id: string }
        Returns: {
          pending_deposits_amount: number
          pending_deposits_count: number
          pending_withdrawals_amount: number
          pending_withdrawals_count: number
          thirty_day_net: number
        }[]
      }
      finance_recompute_balance: {
        Args: {
          p_account: number
          p_cached: number
          p_computed: number
          p_org: string
        }
        Returns: string
      }
      finance_reconcile_balances: {
        Args: { p_org: string }
        Returns: {
          account_id: number
          cached: number
          computed: number
          delta: number
        }[]
      }
      finance_reject_entry: {
        Args: { p_approver_id: number; p_entry_id: string; p_reason: string }
        Returns: number
      }
      finance_reverse_entry: {
        Args: { p_actor_id: number; p_entry_id: string; p_reason: string }
        Returns: string
      }
      finance_rollup: {
        Args: { p_bucket: string; p_org: string; p_since: string }
        Returns: {
          bucket: string
          category: string
          entries: number
          money_in: number
          money_out: number
        }[]
      }
      finance_settle_operation: {
        Args: {
          p_account: number
          p_actor: number
          p_costs: Json
          p_expect: Json
          p_operation: string
          p_org: string
          p_payouts: Json
        }
        Returns: string
      }
      finance_statement_heads: {
        Args: { p_handles: string[]; p_org: string }
        Returns: {
          closed_at: string
          difference: number
          filed_at: string
          handle_key: string
          id: string
        }[]
      }
      finance_transfer: {
        Args: {
          p_actor: number
          p_amount: number
          p_from: number
          p_org: string
          p_reason: string
          p_request: string
          p_to: number
        }
        Returns: string
      }
      fleet_end_loan: {
        Args: {
          p_actor: number
          p_loan: string
          p_org: string
          p_outcome: string
        }
        Returns: undefined
      }
      fleet_extend_loan: {
        Args: {
          p_actor: number
          p_borrower: number
          p_due_at: string
          p_loan: string
          p_org: string
        }
        Returns: undefined
      }
      fleet_lend: {
        Args: {
          p_actor: number
          p_borrower: number
          p_due_at: string
          p_note: string
          p_org: string
          p_partner_label: string
          p_partner_org: string
          p_ship: number
          p_source: string
          p_term: string
        }
        Returns: string
      }
      fleet_status_of: {
        Args: {
          p_archived: boolean
          p_condition: string
          p_lent: boolean
          p_stored: boolean
        }
        Returns: Database["public"]["Enums"]["ship_status"]
      }
      get_org_secret: {
        Args: { p_name: string; p_org_id: string }
        Returns: string
      }
      gov_case_list_page: {
        Args: {
          p_after_at?: string
          p_after_id?: string
          p_kind?: string
          p_limit?: number
          p_org: string
          p_q?: string
          p_stage?: string
          p_viewer: number
        }
        Returns: Json
      }
      gov_cast_ballot: {
        Args: {
          p_choices: Json
          p_election: number
          p_org: string
          p_user: number
          p_voter_hash: string
        }
        Returns: string
      }
      gov_certify_election: {
        Args: {
          p_actor: number
          p_election: number
          p_end_holder_ids: number[]
          p_org: string
          p_term_ends_at?: string
          p_winner_user_ids: number[]
        }
        Returns: boolean
      }
      gov_clock_due: {
        Args: { p_checks: Json; p_orgs: string[] }
        Returns: {
          due_org: string
          due_tables: string[]
        }[]
      }
      gov_enter_judgment: {
        Args: {
          p_case: string
          p_now?: string
          p_org: string
          p_signer: number
          p_version: number
        }
        Returns: Json
      }
      gov_judgment_list_page: {
        Args: {
          p_after_at?: string
          p_after_id?: string
          p_finding?: string
          p_kind?: string
          p_limit?: number
          p_org: string
          p_q?: string
          p_viewer: number
        }
        Returns: Json
      }
      gov_justice_pause: {
        Args: { p_now?: string; p_org: string }
        Returns: number
      }
      gov_justice_pause_if_off: { Args: { p_org: string }; Returns: number }
      gov_justice_resume: {
        Args: { p_now?: string; p_org: string }
        Returns: number
      }
      gov_lapse_case: {
        Args: { p_case: string; p_now?: string; p_org: string }
        Returns: Json
      }
      gov_open_case: {
        Args: { p_case: Json; p_draw: Json; p_now?: string; p_org: string }
        Returns: Json
      }
      gov_restructure: {
        Args: {
          p_actor: number
          p_adopt_tabs?: string[]
          p_base: Json
          p_org: string
          p_plan: Json
        }
        Returns: Json
      }
      hr_raise_sensitivity: {
        Args: {
          p_actor: number
          p_case: string
          p_named: number[]
          p_org: string
          p_reason: string
          p_tier: string
        }
        Returns: string
      }
      hr_record_finding: {
        Args: {
          p_base_stage: string
          p_case: string
          p_decided_by: number
          p_org: string
          p_outcome: string
          p_reason: string
          p_sanctions: Json
          p_shown: string
        }
        Returns: Json
      }
      hr_set_pipeline: {
        Args: { p_base_version: number; p_org: string; p_stages: Json }
        Returns: {
          due_days: number
          id: string
          name: string
          position: number
          stage_type: string
        }[]
      }
      intel_advisory_reclassify: {
        Args: {
          p_advisory: string
          p_fields?: Json
          p_level: number
          p_markers: number[]
          p_org: string
          p_seen_level: number
          p_seen_markers: number[]
        }
        Returns: string
      }
      intel_index_page: {
        Args: {
          p_advisory?: boolean
          p_after_id?: string
          p_after_last?: string
          p_after_rank?: number
          p_board: boolean
          p_bypass: boolean
          p_decaying?: boolean
          p_kind?: string
          p_level: number
          p_limit?: number
          p_markers: number[]
          p_now?: string
          p_org: string
          p_place?: number
          p_q?: string
          p_source?: string
          p_tag?: string
          p_viewer: number
          p_words?: string[]
        }
        Returns: Json
      }
      intel_report_reclassify: {
        Args: {
          p_actor?: number
          p_fields?: Json
          p_level: number
          p_markers: number[]
          p_mode: string
          p_now?: string
          p_org: string
          p_report: string
          p_seen_level: number
          p_seen_markers: number[]
          p_seen_state: string
        }
        Returns: string
      }
      logistics_era_counts: { Args: { p_org: string }; Returns: Json }
      logistics_short: {
        Args: { p_kind: string; p_limit: number; p_org: string }
        Returns: {
          catalog_id: number
          held: number
          item_name: string
          min_level: number
          place_id: number
          place_name: string
          ref_id: number
          total: number
          unit: string
        }[]
      }
      logistics_start_era: {
        Args: {
          p_actor: number
          p_expected: Json
          p_name: string
          p_org: string
        }
        Returns: Json
      }
      logistics_undo_era: {
        Args: { p_actor: number; p_era: number; p_org: string }
        Returns: Json
      }
      logistics_work: {
        Args: { p_org: string; p_since: string }
        Returns: {
          acts: number
          kind: string
          user_id: number
        }[]
      }
      marketplace_accept_line: {
        Args: {
          p_contract: string
          p_kind: string
          p_line: number
          p_org: string
          p_qty: number
          p_stamps: Json
        }
        Returns: Json
      }
      marketplace_deliver_stage: {
        Args: {
          p_actor: number
          p_contract: string
          p_now: string
          p_org: string
          p_stage: number
        }
        Returns: Json
      }
      marketplace_drop_orphans: { Args: { p_limit: number }; Returns: number }
      marketplace_receive_stage: {
        Args: {
          p_actor: number
          p_contract: string
          p_now: string
          p_org: string
          p_stage: number
        }
        Returns: Json
      }
      marketplace_reverse_stage: {
        Args: {
          p_actor: number
          p_contract: string
          p_now: string
          p_org: string
          p_reason: string
          p_stage: number
        }
        Returns: Json
      }
      marketplace_shelf_counts: {
        Args: {
          p_caps: Json
          p_filters: Json
          p_org: string
          p_partners: string[]
          p_platform: boolean
        }
        Returns: Json
      }
      marketplace_shelf_page: {
        Args: {
          p_after: Json
          p_caps: Json
          p_filters: Json
          p_limit: number
          p_org: string
          p_partners: string[]
          p_platform: boolean
        }
        Returns: Json
      }
      marketplace_trader_record: {
        Args: { p_member: number; p_now: string; p_org: string }
        Returns: Json
      }
      operation_leave_seat: {
        Args: { p_actor: number; p_op: string; p_org: string; p_user: number }
        Returns: number
      }
      operation_ran_at: {
        Args: { o: Database["public"]["Tables"]["operations"]["Row"] }
        Returns: string
      }
      operation_seat_snapshot: {
        Args: { p_op: string; p_org: string }
        Returns: number
      }
      operation_set_payout_shares: {
        Args: { p_operation: string; p_org: string; p_shares: Json }
        Returns: number
      }
      operation_take_seat: {
        Args: {
          p_actor: number
          p_op: string
          p_org: string
          p_slot: number
          p_user: number
        }
        Returns: {
          moved_from: number
          slot_id: number
        }[]
      }
      org_promote_client_capped: {
        Args: {
          p_client_role: number
          p_limit: number
          p_member_role: number
          p_now?: string
          p_org: string
          p_user: number
        }
        Returns: Json
      }
      places_archive: {
        Args: { p_actor?: number; p_org: string; p_place: number }
        Returns: Json
      }
      platform_org_signal_facts: {
        Args: never
        Returns: {
          client_count: number
          discord_configured: boolean
          org_id: string
        }[]
      }
      platform_resolve_notice: {
        Args: {
          p_now: string
          p_still_works: string
          p_target: string
          p_title: string
        }
        Returns: string
      }
      platform_roster_over: {
        Args: { p_alert_at: number; p_limit: number }
        Returns: {
          over_name: string
          over_org: string
          over_slug: string
          over_users: number
        }[]
      }
      public_stats_for_org: {
        Args: { org_id: string }
        Returns: {
          avg_rating_times10: number
          avg_response_minutes: number
          last30_completed: number
          total_completed: number
        }[]
      }
      qm_adjust_inventory: {
        Args: {
          p_actor_id: number
          p_delta: number
          p_inventory_id: number
          p_notes: string
          p_reason: string
        }
        Returns: string
      }
      qm_fulfil_issuance: {
        Args: { p_actor_id: number; p_issuance_id: number }
        Returns: number
      }
      qm_issue_bulk: {
        Args: {
          p_actor_id: number
          p_due_back_at: string
          p_issued_to: number
          p_lines: Json
          p_notes: string
          p_operation_uuid: string
        }
        Returns: number[]
      }
      qm_issue_direct: {
        Args: {
          p_actor_id: number
          p_due_back_at: string
          p_inventory_id: number
          p_issued_to: number
          p_notes: string
          p_operation_uuid: string
          p_quantity: number
        }
        Returns: number
      }
      qm_issue_unit_ask: {
        Args: {
          p_actor: number
          p_ask: string
          p_members: number[]
          p_now: string
          p_org: string
        }
        Returns: Json
      }
      qm_merge_and_archive: {
        Args: { p_actor_id: number; p_sibling_id: number; p_source_id: number }
        Returns: Json
      }
      qm_overview_stats: {
        Args: { p_org_id: string }
        Returns: {
          distinct_skus: number
          items_on_issue: number
          overdue_count: number
          pending_requests: number
          total_items: number
        }[]
      }
      qm_record_counts: {
        Args: { p_org: string; p_user_ids: number[] }
        Returns: {
          damaged: number
          era: number
          holding: number
          late: number
          on_time: number
          overdue: number
          user_id: number
          wiped: number
          written_off: number
        }[]
      }
      qm_return_bulk: {
        Args: { p_actor_id: number; p_lines: Json; p_notes: string }
        Returns: number
      }
      qm_return_issuance: {
        Args: {
          p_actor_id: number
          p_issuance_id: number
          p_notes: string
          p_outcome: string
          p_returned_qty: number
        }
        Returns: number
      }
      qm_transfer_inventory: {
        Args: {
          p_actor: number
          p_condition: string
          p_org: string
          p_quantity: number
          p_source: number
          p_to_place: number
        }
        Returns: Json
      }
      qm_write_off_issuance: {
        Args: {
          p_actor_id: number
          p_issuance_id: number
          p_notes: string
          p_outcome: string
        }
        Returns: number
      }
      release_cron_lock: {
        Args: { p_job_name: string; p_worker_id: string }
        Returns: undefined
      }
      settings_member_value: {
        Args: { s: Database["public"]["Tables"]["settings"]["Row"] }
        Returns: Json
      }
      settings_replace_if_unchanged: {
        Args: { p_expected: Json; p_key: string; p_next: Json; p_org: string }
        Returns: boolean
      }
      structure_reorder: {
        Args: {
          p_ids: number[]
          p_kind: string
          p_org: string
          p_parent?: number
        }
        Returns: number
      }
      support_cast_voice: {
        Args: { p_org: string; p_thread: string; p_user: number }
        Returns: number
      }
      support_decide_thread: {
        Args: {
          p_actor: string
          p_build: string
          p_line: string
          p_state: string
          p_thread: string
          p_words: string
        }
        Returns: number
      }
      support_withdraw_voice: {
        Args: { p_org: string; p_thread: string; p_user: number }
        Returns: number
      }
      trusted_intel_feed_key_replace_if_unchanged: {
        Args: {
          p_expected: string
          p_feed: string
          p_next: string
          p_org: string
        }
        Returns: boolean
      }
      try_acquire_cron_lock: {
        Args: {
          p_hold_seconds: number
          p_job_name: string
          p_worker_id: string
        }
        Returns: boolean
      }
      warehouse_adjust_stock: {
        Args: {
          p_actor_id: number
          p_delta: number
          p_notes: string
          p_reason: string
          p_stock_id: number
        }
        Returns: string
      }
      warehouse_ask_withdrawal: {
        Args: {
          p_asking_label: string
          p_asking_org: string
          p_category: string
          p_member: number
          p_member_max: number
          p_notes: string
          p_org: string
          p_quantity: number
          p_stock: number
          p_term: string
        }
        Returns: Json
      }
      warehouse_fulfil_request: {
        Args: { p_actor_id: number; p_request_id: string }
        Returns: string
      }
      warehouse_marketplace_deliver: {
        Args: { p_actor_id: number; p_contract_id: string }
        Returns: string
      }
      warehouse_marketplace_reverse: {
        Args: {
          p_actor_id: number
          p_contract_id: string
          p_reason_text: string
        }
        Returns: string
      }
      warehouse_overview_stats: {
        Args: { p_org_id: string }
        Returns: {
          low_stock_count: number
          open_request_count: number
          total_on_hand: number
          total_reserved: number
          total_stocks: number
        }[]
      }
      warehouse_transfer_stock: {
        Args: {
          p_actor_id: number
          p_from_stock_id: number
          p_notes: string
          p_quantity: number
          p_to_stock_id: number
        }
        Returns: string
      }
      wiki_search: {
        Args: {
          p_held: number[]
          p_level: number
          p_limit: number
          p_org: string
          p_q: string
        }
        Returns: {
          caveat_codes: string[]
          classification_level: number
          heading: string
          heading_id: string
          page_id: string
          snippet: string
          template: string
          title: string
        }[]
      }
      wiki_wanted: {
        Args: {
          p_after_count: number
          p_after_label: string
          p_held: number[]
          p_level: number
          p_limit: number
          p_org: string
        }
        Returns: {
          label: string
          page_count: number
          source_ids: string[]
        }[]
      }
      wiki_write_page: {
        Args: {
          p_actor: number
          p_caveats: number[]
          p_excerpt: string
          p_expected: string
          p_fields: Json
          p_from_wanted: string
          p_links: Json
          p_now?: string
          p_org: string
          p_overwrite: boolean
          p_page: string
          p_reader_held: number[]
          p_reader_level: number
          p_sections: Json
          p_seen_caveats: number[]
          p_seen_level: number
          p_word_count: number
        }
        Returns: Json
      }
      wiki_write_text_source: {
        Args: {
          p_expected: Json
          p_from_id: string
          p_from_kind: string
          p_links: Json
          p_org: string
          p_texts: Json
        }
        Returns: Json
      }
      wiki_writers: {
        Args: {
          p_held: number[]
          p_level: number
          p_limit: number
          p_org: string
        }
        Returns: {
          last_at: string
          page_count: number
          user_id: number
        }[]
      }
    }
    Enums: {
      alliance_status: "Pending" | "Active" | "Dissolved"
      alliance_type: "Alliance" | "Rivalry" | "Neutral"
      announcement_type: "Information" | "Warning" | "Danger"
      application_status:
        | "Applied"
        | "Screening"
        | "Interviewing"
        | "On Hold"
        | "Offered"
        | "Rejected"
        | "Accepted"
        | "Hired"
        | "Withdrawn"
      conduct_record_type:
        | "Commendation"
        | "Observation"
        | "Counseling"
        | "Warning"
        | "Infraction"
      intel_subject_type: "Person" | "Organization"
      intel_threat_level: "None" | "Low" | "Medium" | "High" | "Critical"
      job_posting_status: "Draft" | "Open" | "Closed" | "Filled"
      location_type: "System" | "Planet" | "Moon" | "Station" | "Facility"
      operation_status: "Planning" | "Scheduled" | "Active" | "Concluded"
      operation_type:
        | "PvP"
        | "PvE"
        | "Non-Combat"
        | "Training"
        | "Social"
        | "Mixed"
      service_request_status:
        | "Submitted"
        | "Triaged"
        | "Accepted"
        | "In-Progress"
        | "Success"
        | "Failed"
        | "Cancelled"
        | "Refused"
        | "Aborted"
        | "GameError"
      ship_status: "Active" | "Stored" | "Damaged" | "Lent" | "Sold"
      threat_level: "None" | "Low" | "Medium" | "High" | "Critical" | "PVP"
      transfer_request_status: "Pending" | "Approved" | "Denied" | "Cancelled"
      urgency_level: "Low" | "Medium" | "High" | "Critical"
      warrant_action: "Caution" | "High Caution" | "Extreme Caution"
      warrant_status: "Active" | "Claimed" | "Cancelled" | "Standing"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      alliance_status: ["Pending", "Active", "Dissolved"],
      alliance_type: ["Alliance", "Rivalry", "Neutral"],
      announcement_type: ["Information", "Warning", "Danger"],
      application_status: [
        "Applied",
        "Screening",
        "Interviewing",
        "On Hold",
        "Offered",
        "Rejected",
        "Accepted",
        "Hired",
        "Withdrawn",
      ],
      conduct_record_type: [
        "Commendation",
        "Observation",
        "Counseling",
        "Warning",
        "Infraction",
      ],
      intel_subject_type: ["Person", "Organization"],
      intel_threat_level: ["None", "Low", "Medium", "High", "Critical"],
      job_posting_status: ["Draft", "Open", "Closed", "Filled"],
      location_type: ["System", "Planet", "Moon", "Station", "Facility"],
      operation_status: ["Planning", "Scheduled", "Active", "Concluded"],
      operation_type: [
        "PvP",
        "PvE",
        "Non-Combat",
        "Training",
        "Social",
        "Mixed",
      ],
      service_request_status: [
        "Submitted",
        "Triaged",
        "Accepted",
        "In-Progress",
        "Success",
        "Failed",
        "Cancelled",
        "Refused",
        "Aborted",
        "GameError",
      ],
      ship_status: ["Active", "Stored", "Damaged", "Lent", "Sold"],
      threat_level: ["None", "Low", "Medium", "High", "Critical", "PVP"],
      transfer_request_status: ["Pending", "Approved", "Denied", "Cancelled"],
      urgency_level: ["Low", "Medium", "High", "Critical"],
      warrant_action: ["Caution", "High Caution", "Extreme Caution"],
      warrant_status: ["Active", "Claimed", "Cancelled", "Standing"],
    },
  },
} as const
