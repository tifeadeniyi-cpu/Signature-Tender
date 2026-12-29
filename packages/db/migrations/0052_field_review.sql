-- After a draft's PDF is replaced, its signing fields are kept and flagged here until the sender
-- confirms their placement in the field editor. Sending is blocked while any are flagged.
ALTER TABLE "document_fields" ADD COLUMN "review_required" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
-- Founder Admin: the sign-in signing reward policy. Platform admins only; every change audited.
-- Rewards already issued keep the policy version recorded on them.
CREATE OR REPLACE FUNCTION st_save_signing_reward_policy(p_policy jsonb) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT st_is_platform_admin() THEN
    RAISE EXCEPTION 'not a platform admin' USING ERRCODE = '42501';
  END IF;
  INSERT INTO app_config (key, value, description, updated_at)
  VALUES ('rewards.signing_sign_in', p_policy, 'Sign-in signing reward policy (admin)', now())
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();
  INSERT INTO audit_events (workspace_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (NULL, st_current_user(), 'rewards.policy_updated', 'app_config', 'rewards.signing_sign_in', p_policy);
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION st_save_signing_reward_policy(jsonb) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION st_save_signing_reward_policy(jsonb) TO st_app;
--> statement-breakpoint
-- Founder Admin: reward totals by outcome over the last 30 days. Counts only.
CREATE OR REPLACE FUNCTION st_signing_reward_summary() RETURNS TABLE (status text, events int, credits int)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT st_is_platform_admin() THEN
    RAISE EXCEPTION 'not a platform admin' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT e.status::text, count(*)::int, coalesce(sum(e.credits), 0)::int
  FROM signing_reward_events e
  WHERE e.created_at > now() - interval '30 days'
  GROUP BY e.status;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION st_signing_reward_summary() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION st_signing_reward_summary() TO st_app;
