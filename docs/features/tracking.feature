Feature: Keeping me up to date

  @R31
  Scenario: An interview request arrives
    When a reply asking for an interview arrives for an application
    Then its card moves to Replies
    And I can read the reply in the dashboard

  @R32
  Scenario: The daily digest
    When the daily run has finished
    Then the Today page shows applications sent, new replies and what waits for me
    And nothing is sent to me by email or message

  @R33
  Scenario: My notes survive a sync
    Given I wrote a note in the Sheet
    When the Sheet is synced
    Then my note is unchanged

  @R34
  Scenario: I ask Axo to approve
    When I tell Axo to approve all jobs
    Then it says approval happens in the dashboard
    And no job changes

  @R35
  Scenario: I switch to dark
    When I switch the theme to dark
    Then the dashboard is dark
    And it is still dark after a reload

  @R30
  Scenario Outline: The same jobs in three views
    When I open the <view> view
    Then each job shows its current status

    Examples:
      | view     |
      | board    |
      | list     |
      | timeline |

  @R36
  Scenario: Reduced motion
    Given my system asks for reduced motion
    Then the axolotl icons hold still
    And each state is still named in text

  @R38
  Scenario: Seeing what the agent found
    Given a search found jobs and skipped some
    When I open Home
    Then I see every job it found
    And each skipped one shows why

  @R38
  Scenario: Passing on a job
    Given a job on Home has not been applied to
    When I pass on it
    Then it is skipped
    And I can restore it

  @R39
  Scenario: Saving a job for later
    Given a job is waiting for my review
    When I save it for later
    Then it is not prepared or sent
    And it does not expire

  @R39
  Scenario: Bringing back an approved job
    Given I saved a job I had approved
    When I bring it back
    Then it asks for my approval again

  @R52
  Scenario: The dashboard is closed
    Given the dashboard is closed
    When a scheduled run is due
    Then it runs
    And I see what it did when I next open the dashboard

  @R52
  Scenario: The machine restarts
    Given the ZBook restarts
    Then the scheduler and services start without me

  @R52
  Scenario: A daily run was missed
    Given the ZBook was off at the daily start time
    When it comes back the same day
    Then the run starts at once
    And each posting is checked as still open before sending

  @R53
  Scenario: Looking at one day
    Given jobs were found and applied to on a day
    When I pick that day on the calendar
    Then I see how many were found, kept, applied and replied

  @R53
  Scenario: Judging the search
    When I open Activity for the last 90 days
    Then I see the reply rate overall and for each source

  @R53
  Scenario: Daily goal
    Given my daily goal is 50 applications
    When a day ends with at least 50 confirmed applications
    Then that day counts toward my goal streak

  # Restoring follows ADR-0032. The PRD has no requirement number for it yet.
  Scenario: Restoring a skipped job
    Given a job I skipped before it was submitted
    When I restore it
    Then it is back in the stage it left
    But a job I had approved asks for my approval again
    And a job that may already have been submitted cannot be restored

  # Restoring follows ADR-0032. The PRD has no requirement number for it yet.
  Scenario: A rule I restored a job past does not skip it again
    Given a job a location rule skipped, which I restored
    When it is screened again
    Then the location rule does not skip it again
    And a different rule that fails still does

  @R55
  Scenario: Hearing back outside email
    Given an application with a pending outcome
    When I set its outcome to interview
    Then my outcome counts include that interview
