Feature: Applying

  @R20
  Scenario: The daily run stops at the cap
    Given the cap is 60 and 70 approved jobs are waiting
    When the daily run finishes
    Then 60 are submitted and 10 stay ready

  @R22
  Scenario: The form does not match the brief
    Given a filled field differs from the approved brief
    When the gate checks the form
    Then nothing is submitted
    And the job needs me

  @R23
  Scenario: No confirmation
    Given submit was clicked and no confirmation appears
    Then the job needs me
    And it is not submitted again

  @R24
  Scenario: A CAPTCHA blocks one job
    Given a job shows a CAPTCHA
    Then it is parked
    And the next job starts

  @R25
  Scenario: I take over
    Given a form is being filled
    When I take over in the live view
    Then the worker stops typing until I hand it back

  @R21
  Scenario: A platform that is automatic fails once
    Given Greenhouse is automatic
    When a Greenhouse submit fails a check
    Then Greenhouse goes back to approve mode

  @R21
  Scenario: Automatic mode
    Given Greenhouse is in automatic mode
    When an unflagged brief passes review
    Then it becomes ready without my approval
    And a flagged brief waits for me

  @R26
  Scenario: A platform without a filler
    When I open a job on a platform without a filler
    Then I get an answer sheet
    And the job is submitted only when I confirm

  @R21
  Scenario: Dry run
    Given dry run is on
    When an approved job is filled
    Then nothing is submitted

  @R27
  Scenario: The approval record counts only clean submissions
    Given Greenhouse has a record of 5
    When I approve 10 Greenhouse jobs
    Then the record is still 5
    And it rises as each one is confirmed with no errors

  @R27
  Scenario: A send-back resets the record
    Given Greenhouse has a record of 12
    When I send a Greenhouse brief back
    Then the record is 0

  @R28
  Scenario: The posting has closed
    Given an approved job whose posting has closed
    When its turn comes
    Then nothing is submitted
    And the job is skipped with that reason

  @R28
  Scenario: Waiting too long
    Given an application has waited 7 days for my review
    Then it is dropped with that reason

  @R21
  Scenario: Switching releases what is waiting
    Given 8 unflagged and 2 flagged Greenhouse briefs are waiting
    When I switch Greenhouse to automatic and confirm
    Then 8 jobs become ready
    And the 2 flagged ones still wait for me

  @R29
  Scenario: Pausing a form being filled
    Given a form is being filled
    When I pause that job
    Then nothing is submitted
    And the next job starts

  @R29
  Scenario: Resuming
    Given I paused a job
    When I resume it
    Then the posting is checked as still open
    And the form is filled again from the start

  @R56
  Scenario: Proof of what was submitted
    Given an application was submitted by the worker
    When I open its proof
    Then I see each field's approved value beside the value read from the form

  Scenario: Submitting needs a claim and a place under the daily cap
    Given a job is ready and nobody holds it
    When a loop asks to start submitting without a current claim
    Then nothing is submitted
    And the job is still ready

  Scenario: The daily cap is reached
    Given today's starts have used every place under the daily cap
    When a loop asks for the next job to apply
    Then the answer says the cap is reached
    And no job is started

  Scenario: A worker that stops during a submit
    Given a job is being submitted
    When its lease runs out
    Then the job waits for me, marked as maybe submitted
    And no loop takes it again on its own

  Scenario: Queueing a found job
    Given a job the search found
    When I press Apply on its card
    Then it is shortlisted and says "Queued" and "Not applied yet"
    And no station works on it

  Scenario: Taking a queued job back
    Given a job is queued
    When I press Take back
    Then it is found again

  Scenario: A queued job whose posting is gone
    Given a job is queued
    When a search no longer lists it
    Then it stays in the list, and its card on Home, its card on the board and its job page say that the last search didn't list it

  Scenario: Apply fills the whole form and sends nothing
    Given a found Greenhouse job, my saved profile, answers and résumé
    When I press Apply on it
    Then every field that they or a written answer can fill is filled while I watch
    And the filled form is checked and approved in at most two rounds
    And nothing is submitted

  Scenario: A field only I can answer
    Given a form with a required consent box
    When the fill ends
    Then the job page and Home say that it needs me, with each such field and why

  Scenario: The form cannot be checked
    Given the day's writing limit is reached
    When I press Apply on a found job
    Then my contact details, saved answers and résumé are still filled
    And the form is not approved, and the job page says why

  Scenario: More forms than can be open at once
    Given five forms are being filled
    When I press Apply on a sixth job
    Then it waits its turn

  Scenario: A CAPTCHA stops one form
    Given a form being filled shows a CAPTCHA
    Then that form stops and tells me
    And the other forms carry on

  Scenario: Filling is not set up
    Given the worker or one of its walls is missing
    When I press Apply
    Then no form is opened
    And the dashboard says filling is not set up
