Feature: Preparing and approving applications

  @R10 @R11
  Scenario: A question the profile cannot answer
    Given a form asks something my profile and answer bank do not cover
    When the brief is written
    Then the job needs me
    And no answer is made up

  @R11
  Scenario: I answer once
    Given I answered a question for one job
    When another job asks the same question
    Then my answer is used

  @R14
  Scenario: Approving in a batch
    Given 40 unflagged briefs and 6 flagged ones are waiting
    When I approve a batch of 20
    Then 20 jobs become ready
    And the other 20 and the 6 flagged ones still wait for me

  @R14
  Scenario: Holding one back
    Given a batch of 15 is shown
    When I untick one and approve
    Then 14 jobs become ready
    And the unticked one still waits for me

  @R15
  Scenario: I edit an answer
    Given a brief is waiting for me
    When I change an answer
    Then the change is fact-checked and saved for reuse
    And the job does not count as approved without edits

  @R12
  Scenario: A claim my profile does not support
    Given a drafted answer claims experience my profile lacks
    When the brief is checked
    Then it goes back to the Writer

  @R13
  Scenario: Filling the queue before the daily run
    Given fewer briefs are waiting than the daily target
    When the prepare loop runs
    Then it prepares more while matching jobs remain

  @R16
  Scenario: Tailoring a résumé
    Given a job asks for Kubernetes
    When the résumé is tailored
    Then lines about Kubernetes move up
    And the résumé has exactly the same lines as before

  @R16
  Scenario: A tailored résumé that changes a line
    Given the tailored résumé differs from the base by one word
    When the lines are checked
    Then the brief is not offered

  Scenario: Two loops never take the same job
    Given two jobs are waiting to be prepared
    When two loops ask for work at the same moment
    Then each loop gets a different job

  Scenario: A loop that stops gives its job back
    Given a loop took a job and stopped without reporting
    When its lease runs out
    Then the job is waiting for a loop again, in the same stage

  Scenario: A job that loops keep losing goes to me
    Given a job's lease has run out twice
    When it runs out a third time
    Then the job needs me, and the reason says why

  @R12
  Scenario: Apply writes a letter
    Given a found job with a description and my saved profile
    When I press Apply on it
    Then a letter is written, checked in code and reviewed
    And it waits for me on the job page
    And nothing is filled in or sent

  @R14
  Scenario: I approve the letter I read
    Given a letter is waiting for me
    When I approve it
    Then the job is ready
    And the page says nothing has been sent
